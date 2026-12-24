/**
 * A tiny Socket.IO-compatible client over a plain WebSocket.
 *
 * The Cloudflare Worker (Durable Object) speaks a minimal JSON protocol:
 *   client -> server: {"e": "eventName", "d": data}
 *   server -> client: {"e": "eventName", "d": data}
 * This class exposes the subset of the socket.io-client API the app uses
 * (on/off/once/emit/volatile.emit/connect/disconnect/connected/id), so the rest
 * of the app does not need to know which transport is in use.
 */
import { access, getCurrentRoom } from "./access";

type Handler = (...args: any[]) => void;

/** Close codes sent by the server */
export const CLOSE_UNAUTHORIZED = 4001;
export const CLOSE_NOT_CONFIGURED = 4003;
export const CLOSE_KICKED = 4000;
export const CLOSE_ROOM_NOT_FOUND = 4004;
export const CLOSE_ROOM_CLOSED = 4005;

const MIN_RETRY_MS = 500;
const MAX_RETRY_MS = 8000;
/** How often we check that the connection is alive */
const HEARTBEAT_MS = 5000;
/** No message from the server for this long = the connection is dead */
const DEAD_AFTER_MS = 15000;

export class WsSocket {
  /** The socket the app is currently using (for small online-only widgets) */
  static current: WsSocket | null = null;

  id: string | undefined = undefined;
  connected = false;

  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<Handler>>();
  private queue: string[] = [];
  private wantConnected = true;
  private retryMs = MIN_RETRY_MS;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastMessageAt = 0;

  readonly volatile = {
    emit: (event: string, data?: unknown) => {
      if (this.connected) this.emit(event, data);
    },
  };

  constructor(private readonly path = `/ws/${getCurrentRoom()}`) {
    WsSocket.current = this;
    // Reconnect right away when a phone wakes up / the tab becomes visible
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.reconnectNow();
    });
    window.addEventListener("online", () => this.reconnectNow());
    // Heartbeat: a connection can die silently (laptop sleep, Wi-Fi change,
    // phone locked). Without this, messages would be "sent" into nothing and
    // the app would wait forever (e.g. an upload stuck on the first image).
    setInterval(() => this.checkAlive(), HEARTBEAT_MS);
    this.open();
  }

  private url(): string {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    // Credentials are sent in the first message, not in the URL (URLs end up in logs)
    return `${proto}//${window.location.host}${this.path}`;
  }

  private open(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url());
    } catch (err) {
      this.fire("connect_error", err instanceof Error ? err : new Error(String(err)));
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    this.lastMessageAt = Date.now();

    ws.onopen = () => {
      this.lastMessageAt = Date.now();
      ws.send(
        JSON.stringify({
          e: "__auth",
          d: {
            k: access.getJoinKey() ?? "",
            p: access.getHostPassword() ?? "",
            h: access.getHostToken() ?? "",
          },
        })
      );
    };

    ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      let msg: { e?: string; d?: unknown };
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : "");
      } catch {
        return;
      }
      if (!msg || typeof msg.e !== "string") return;
      if (msg.e === "__pong") return;
      if (msg.e === "__hello") {
        // Server confirmed the connection (and our credentials)
        this.id = (msg.d as { id: string }).id;
        this.connected = true;
        this.retryMs = MIN_RETRY_MS;
        this.fire("connect");
        // Flush anything emitted while offline, after the "connect" handlers
        // had a chance to re-register this client (the "reconnect" event).
        const pending = this.queue;
        this.queue = [];
        for (const raw of pending) ws.send(raw);
        return;
      }
      this.fire(msg.e, msg.d);
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      const wasConnected = this.connected;
      this.connected = false;

      if (ev.code === CLOSE_ROOM_NOT_FOUND || ev.code === CLOSE_ROOM_CLOSED) {
        // The host closed the game, or it was deleted / the link is wrong
        this.wantConnected = false;
        access.forgetRoom(getCurrentRoom());
        window.location.href = ev.code === CLOSE_ROOM_CLOSED ? "/?closed=1" : "/?missing=1";
        return;
      }

      if (ev.code === CLOSE_UNAUTHORIZED || ev.code === CLOSE_NOT_CONFIGURED) {
        this.wantConnected = false;
        access.reject(ev.code === CLOSE_UNAUTHORIZED ? "unauthorized" : "not_configured");
        this.fire("auth_error", ev.code);
        if (wasConnected) this.fire("disconnect", "io server disconnect");
        return;
      }

      if (wasConnected) {
        this.fire("disconnect", ev.code === CLOSE_KICKED ? "io server disconnect" : "transport close");
      } else {
        this.fire("connect_error", new Error(`WebSocket closed (${ev.code})`));
      }
      this.scheduleRetry();
    };

    // onerror is always followed by onclose; nothing to do here
    ws.onerror = () => {};
  }

  /** Ping the server, and drop a connection that stopped answering */
  private checkAlive(): void {
    const ws = this.ws;
    if (!ws) return;
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ e: "__ping" }));
      } catch {
        // handled below
      }
    }
    // Background tabs get their timers slowed down by the browser, so the
    // silence there doesn't mean much; we re-check when the tab is visible.
    if (document.visibilityState === "visible" && Date.now() - this.lastMessageAt > DEAD_AFTER_MS) {
      this.dropDeadConnection();
    }
  }

  /** Ping now and drop the connection if nothing comes back within a few seconds */
  private probe(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const sentAt = Date.now();
    try {
      ws.send(JSON.stringify({ e: "__ping" }));
    } catch {
      // handled below
    }
    setTimeout(() => {
      if (this.ws === ws && this.lastMessageAt < sentAt) this.dropDeadConnection();
    }, 4000);
  }

  /** Treat the current connection as closed right away and reconnect */
  private dropDeadConnection(): void {
    const ws = this.ws;
    if (!ws) return;
    console.warn("Connection stopped responding - reconnecting");
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close(4002, "no heartbeat");
    } catch {
      // ignore
    }
    this.ws = null;
    const wasConnected = this.connected;
    this.connected = false;
    if (wasConnected) this.fire("disconnect", "transport close");
    this.retryMs = MIN_RETRY_MS;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.wantConnected) this.open();
  }

  private scheduleRetry(): void {
    if (!this.wantConnected || this.retryTimer) return;
    const delay = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.wantConnected) this.open();
    }, delay);
  }

  private reconnectNow(): void {
    if (!this.wantConnected) return;
    if (this.connected) {
      // Back from sleep/background: make sure the connection is really alive
      this.probe();
      return;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryMs = MIN_RETRY_MS;
    this.open();
  }

  private fire(event: string, ...args: unknown[]): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const h of Array.from(set)) {
      try {
        h(...args);
      } catch (err) {
        console.error(`Error in "${event}" handler`, err);
      }
    }
  }

  on(event: string, handler: Handler): this {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler);
    return this;
  }

  once(event: string, handler: Handler): this {
    const wrapper: Handler = (...args) => {
      this.off(event, wrapper);
      handler(...args);
    };
    (wrapper as any).__original = handler;
    return this.on(event, wrapper);
  }

  off(event?: string, handler?: Handler): this {
    if (!event) {
      this.handlers.clear();
      return this;
    }
    const set = this.handlers.get(event);
    if (!set) return this;
    if (!handler) {
      set.clear();
      return this;
    }
    for (const h of Array.from(set)) {
      if (h === handler || (h as any).__original === handler) set.delete(h);
    }
    return this;
  }

  emit(event: string, data?: unknown): this {
    const raw = JSON.stringify(data === undefined ? { e: event } : { e: event, d: data });
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(raw);
    } else {
      this.queue.push(raw);
    }
    return this;
  }

  connect(): this {
    this.wantConnected = true;
    this.reconnectNow();
    if (!this.ws && !this.retryTimer) this.open();
    return this;
  }

  disconnect(): this {
    this.wantConnected = false;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    const wasConnected = this.connected;
    this.connected = false;
    if (ws) ws.close(1000, "client disconnect");
    if (wasConnected) this.fire("disconnect", "io client disconnect");
    return this;
  }
}
