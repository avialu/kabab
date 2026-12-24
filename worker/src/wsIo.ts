/**
 * Minimal Socket.IO-style server adapter over Cloudflare WebSockets.
 *
 * Gives the shared game handlers (server/src/gameHandlers.ts) the small API
 * they use: io.on("connection"), io.emit, io.to(id).emit,
 * io.sockets.sockets.get(id), socket.on/emit/disconnect.
 *
 * Wire format (both directions): JSON {"e": eventName, "d": data}
 */
import type { GameIo, GameSocket } from "../../server/src/gameHandlers.js";

type Handler = (data?: any) => void;

export const CLOSE_KICKED = 4000;
export const CLOSE_UNAUTHORIZED = 4001;
export const CLOSE_NOT_CONFIGURED = 4003;
export const CLOSE_ROOM_NOT_FOUND = 4004;
export const CLOSE_ROOM_CLOSED = 4005;
/** Standard "try again later" code */
export const CLOSE_TRY_LATER = 1013;

function encode(event: string, data?: unknown): string {
  return JSON.stringify(data === undefined ? { e: event } : { e: event, d: data });
}

export class WsConnection implements GameSocket {
  readonly id: string;
  /**
   * isHost: may be the game admin and replace the invitation link (room
   * creator or site owner). isOwner: logged in with the site owner's password
   * (may also manage the base deck).
   */
  readonly data: { isHost: boolean; isOwner: boolean };
  private handlers = new Map<string, Handler[]>();
  private closed = false;

  constructor(
    readonly ws: WebSocket,
    isHost: boolean,
    isOwner: boolean,
    private readonly onClosed: (conn: WsConnection) => void
  ) {
    this.id = crypto.randomUUID();
    this.data = { isHost, isOwner };
  }

  on(event: string, handler: Handler): this {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
    return this;
  }

  emit(event: string, data?: unknown): this {
    this.sendRaw(encode(event, data));
    return this;
  }

  sendRaw(raw: string): void {
    if (this.closed) return;
    try {
      this.ws.send(raw);
    } catch {
      this.markClosed();
    }
  }

  disconnect(): this {
    if (!this.closed) {
      try {
        this.ws.close(CLOSE_KICKED, "disconnected by server");
      } catch {
        // already closed
      }
      this.markClosed();
    }
    return this;
  }

  /** Deliver an incoming event to the registered handlers */
  dispatch(event: string, data?: unknown): void {
    // Never let a client trigger the server-side lifecycle event directly
    if (event === "disconnect") return;
    for (const h of this.handlers.get(event) ?? []) h(data);
  }

  markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClosed(this);
    for (const h of this.handlers.get("disconnect") ?? []) h("transport close");
  }
}

export class WsIo implements GameIo {
  private connectionHandlers: ((socket: WsConnection) => void)[] = [];
  private readonly conns = new Map<string, WsConnection>();
  readonly sockets = { sockets: this.conns };
  /** Called after every broadcast/targeted emit (used to schedule saving) */
  onEmit: () => void = () => {};

  on(_event: "connection", handler: (socket: any) => void): this {
    this.connectionHandlers.push(handler);
    return this;
  }

  emit(event: string, data?: unknown): this {
    const raw = encode(event, data);
    for (const conn of this.conns.values()) conn.sendRaw(raw);
    this.onEmit();
    return this;
  }

  to(socketId: string) {
    return {
      emit: (event: string, data?: unknown) => {
        this.conns.get(socketId)?.emit(event, data);
        this.onEmit();
      },
    };
  }

  /** Register an accepted WebSocket as a new connection */
  addConnection(ws: WebSocket, isHost: boolean, isOwner: boolean): WsConnection {
    const conn = new WsConnection(ws, isHost, isOwner, (c) => this.conns.delete(c.id));
    this.conns.set(conn.id, conn);
    // Tell the client it is connected (and its credentials were accepted)
    conn.emit("__hello", { id: conn.id });
    for (const h of this.connectionHandlers) h(conn);
    return conn;
  }

  get size(): number {
    return this.conns.size;
  }
}
