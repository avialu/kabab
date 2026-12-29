/**
 * GameRoom — one Durable Object that runs the whole game.
 *
 * Replaces the Node server (Express + Socket.IO) when running on Cloudflare:
 *  - holds the GameManager in memory and runs the shared event handlers
 *  - talks to browsers over WebSockets (see wsIo.ts)
 *  - stores uploaded images in its own SQLite storage and serves them at
 *    /img/<id>, so the game state only carries short references
 *  - saves the game state, so it survives the object being evicted from memory
 *  - checks access: an invitation key for players, a host password for the host
 *  - fills the deck from the permanent base deck (BaseDeck.ts) when the
 *    players didn't upload enough, and lets the host manage that base deck
 */
import { DurableObject } from "cloudflare:workers";
import { GameManager } from "../../server/src/game/GameManager.js";
import { GAME_CONSTANTS } from "../../server/src/game/constants.js";
import { attachGameHandlers } from "../../server/src/gameHandlers.js";
import {
  WsIo,
  WsConnection,
  CLOSE_UNAUTHORIZED,
  CLOSE_NOT_CONFIGURED,
  CLOSE_ROOM_NOT_FOUND,
  CLOSE_ROOM_CLOSED,
  CLOSE_TRY_LATER,
} from "./wsIo.js";
import { serializeGame, deserializeGame } from "./snapshot.js";
import {
  BlobStore,
  randomToken,
  decodeImageDataUrl,
  IMAGE_ID_RE,
  imageResponse,
} from "./blobStore.js";
import { sha256Hex, type BaseDeck } from "./BaseDeck.js";
import { passwordAttemptAllowed } from "./passwordLimit.js";
import { OPEN_GAME_MAX_MS, OPEN_GAMES_NAME, type OpenGames } from "./OpenGames.js";

export interface Env {
  GAME_ROOM: DurableObjectNamespace<GameRoom>;
  BASE_DECK: DurableObjectNamespace<BaseDeck>;
  OPEN_GAMES: DurableObjectNamespace<OpenGames>;
  ASSETS: Fetcher;
  /** Limits password attempts per IP address (see passwordLimit.ts) */
  PASSWORD_LIMITER: RateLimit;
  /** Secret: the site owner's password (host in every game, manages the base deck) */
  HOST_PASSWORD?: string;
  /** Secret: password that lets friends create games without the open-game limits */
  CREATOR_PASSWORD?: string;
}

const SAVE_DEBOUNCE_MS = 400;
const GC_INTERVAL_MS = 10 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
const MAX_DISCONNECT_TIME_MS = 30 * 60 * 1000;

// "/img/<room>/<id>" or, from before rooms existed, "/img/<id>"
const IMAGE_REF_GLOBAL_RE = /\/img\/(?:[a-z0-9]{4,16}\/)?([A-Za-z0-9_-]{16,64})/g;
const IMAGE_REF_RE = /^\/img\/(?:[a-z0-9]{4,16}\/)?([A-Za-z0-9_-]{16,64})$/;

export const ROOM_ID_RE = /^[a-z0-9]{4,16}$/;
/**
 * A room nobody is connected to for this long is deleted (with its images).
 * Rooms are meant to be closed by the host when the game is over; this only
 * cleans up the ones that were left open.
 */
const ROOM_IDLE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Limits of an open game (created without a password). They keep strangers from
 * using up the free plan's daily limits, which all games share.
 */
const OPEN_IDLE_TTL_MS = 60 * 60 * 1000;
const OPEN_SAVE_DEBOUNCE_MS = 5000;
const OPEN_MAX_STORED_BYTES = 100 * 1024 * 1024;
const OPEN_MAX_UPLOADS = 500;

/** Events whose `imageData` field is converted to a stored image reference */
const IMAGE_EVENTS = new Set(["uploadImage", "uploadTokenImage", "adminSetBoardBackground"]);

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

/** Host-only events for managing the base deck */
const BASE_DECK_EVENTS = new Set([
  "baseDeckUpload",
  "baseDeckSetHash",
  "baseDeckSaveCurrent",
  "baseDeckList",
  "baseDeckDelete",
]);

/** The one BaseDeck object shared by every game */
const BASE_DECK_NAME = "library";

export class GameRoom extends DurableObject<Env> {
  private sql: SqlStorage;
  private blobs!: BlobStore;
  private baseDeckSize = 0;
  private baseDeckBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
  private io = new WsIo();
  private gameManager!: GameManager;
  private joinKey!: string;
  private origin = "";
  private roomId: string | null = null;
  /** When an open game must end; null for a game created with a password */
  private openUntil: number | null = null;
  private uploads = 0;
  private lastAlarmSet = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastGc = 0;
  private lastCleanup = Date.now();
  private gcRequested = false;
  private broadcastRoomState: () => void = () => {};
  private getClientId: (socketId: string) => string | undefined = () => undefined;
  private cleanupDisconnected: (maxMs: number) => number = () => 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.initStorage();
      this.joinKey = this.getMeta("joinKey") ?? this.setMeta("joinKey", randomToken());
      this.origin = this.getMeta("origin") ?? "";
      this.roomId = this.getMeta("roomId");
      const openUntil = this.getMeta("openUntil");
      this.openUntil = openUntil ? Number(openUntil) : null;
      this.gameManager = this.loadGame();
      const handlers = attachGameHandlers(this.io, this.gameManager, () => this.serverUrl(), {
        decorateRoomState: (rs) => {
          rs.baseDeckSize = this.baseDeckSize;
        },
      });
      this.io.onEmit = () => this.scheduleSave();
      this.broadcastRoomState = handlers.broadcastRoomState;
      this.getClientId = handlers.getClientId;
      this.cleanupDisconnected = handlers.cleanupDisconnected;
      handlers.resumePhaseTimer();
      try {
        await this.readBaseDeckSize();
      } catch (err) {
        console.error("Could not read base deck size", err);
      }
    });
  }

  // ---------------------------------------------------------------- storage

  private initStorage(): void {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    this.blobs = new BlobStore(this.sql);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL, created INTEGER NOT NULL)`);
  }

  private getMeta(key: string): string | null {
    const rows = this.sql.exec<{ value: string }>(`SELECT value FROM meta WHERE key = ?`, key).toArray();
    return rows.length ? rows[0].value : null;
  }

  private setMeta(key: string, value: string): string {
    this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`, key, value);
    return value;
  }

  private loadGame(): GameManager {
    const bytes = this.blobs.read("snapshot");
    if (bytes) {
      try {
        return deserializeGame(new TextDecoder().decode(bytes));
      } catch (err) {
        console.error("Could not restore saved game, starting fresh", err);
      }
    }
    return new GameManager();
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, this.openUntil ? OPEN_SAVE_DEBOUNCE_MS : SAVE_DEBOUNCE_MS);
  }

  private save(): void {
    try {
      const now = Date.now();
      if (now - this.lastCleanup > CLEANUP_INTERVAL_MS) {
        this.lastCleanup = now;
        this.cleanupDisconnected(MAX_DISCONNECT_TIME_MS);
      }
      // Clean-up timer: pushed back while the room is in use
      const alarmEvery = this.openUntil ? 5 * 60 * 1000 : 60 * 60 * 1000;
      if (this.roomId && now - this.lastAlarmSet > alarmEvery) void this.setCleanupAlarm();
      const json = serializeGame(this.gameManager);
      this.blobs.write("snapshot", new TextEncoder().encode(json));
      if (this.gcRequested || now - this.lastGc > GC_INTERVAL_MS) {
        this.gcRequested = false;
        this.lastGc = now;
        this.collectGarbage(json);
      }
    } catch (err) {
      console.error("Failed to save game", err);
    }
  }

  /** Delete stored images the game no longer references */
  private collectGarbage(snapshotJson: string): void {
    const referenced = new Set<string>();
    for (const m of snapshotJson.matchAll(IMAGE_REF_GLOBAL_RE)) referenced.add(m[1]);
    // Keep very recent uploads (could still be in flight)
    const cutoff = Date.now() - 60_000;
    const rows = this.sql
      .exec<{ id: string }>(`SELECT id FROM images WHERE created < ?`, cutoff)
      .toArray();
    for (const { id } of rows) {
      if (!referenced.has(id)) {
        this.sql.exec(`DELETE FROM images WHERE id = ?`, id);
        this.blobs.delete(`img:${id}`);
      }
    }
  }

  /** May this game store another image? Only open games are limited. */
  private hasRoomForImage(): boolean {
    if (!this.openUntil) return true;
    const { total } = this.sql
      .exec<{ total: number }>(`SELECT COALESCE(SUM(size), 0) AS total FROM images`)
      .one();
    return (
      this.uploads < OPEN_MAX_UPLOADS &&
      total + GAME_CONSTANTS.MAX_IMAGE_SIZE <= OPEN_MAX_STORED_BYTES
    );
  }

  /** Store an uploaded data-URL image and return its "/img/<room>/<id>" reference */
  private storeImage(dataUrl: string): string | null {
    const decoded = decodeImageDataUrl(dataUrl, GAME_CONSTANTS.MAX_IMAGE_SIZE);
    if (!decoded) return null;
    this.uploads++;
    const id = randomToken(16);
    this.blobs.write(`img:${id}`, decoded.bytes);
    this.sql.exec(
      `INSERT INTO images (id, mime, size, created) VALUES (?, ?, ?, ?)`,
      id,
      decoded.mime,
      decoded.bytes.length,
      Date.now()
    );
    return `/img/${this.roomId}/${id}`;
  }

  private serveImage(id: string): Response {
    if (!IMAGE_ID_RE.test(id)) return new Response("Not found", { status: 404 });
    const meta = this.sql.exec<{ mime: string }>(`SELECT mime FROM images WHERE id = ?`, id).toArray();
    const bytes = meta.length ? this.blobs.read(`img:${id}`) : null;
    if (!bytes) return new Response("Not found", { status: 404 });
    return imageResponse(bytes, meta[0].mime);
  }

  // ------------------------------------------------------------- networking

  private serverUrl(): string {
    // The QR code / share link: includes the invitation key
    return this.origin
      ? `${this.origin}/r/${this.roomId}?k=${this.joinKey}`
      : "";
  }

  /** Is this a real game (created and not closed)? */
  private exists(): boolean {
    return this.getMeta("created") !== null;
  }

  /**
   * Called (over RPC) by the Worker when someone makes a new game. `open`: it was
   * made without a password. Returns false if this room id is already taken.
   */
  async createRoom(roomId: string, hostToken: string, open: boolean): Promise<boolean> {
    if (this.getMeta("created") !== null || !ROOM_ID_RE.test(roomId)) return false;
    this.roomId = this.setMeta("roomId", roomId);
    this.setMeta("hostToken", hostToken);
    this.setMeta("created", String(Date.now()));
    if (open) {
      this.openUntil = Date.now() + OPEN_GAME_MAX_MS;
      this.setMeta("openUntil", String(this.openUntil));
      this.baseDeckSize = 0;
    }
    await this.setCleanupAlarm();
    return true;
  }

  /** Wake up when the room has been idle for long enough, or an open game must end */
  private async setCleanupAlarm(): Promise<void> {
    const now = Date.now();
    this.lastAlarmSet = now;
    await this.ctx.storage.setAlarm(
      this.openUntil ? Math.min(now + OPEN_IDLE_TTL_MS, this.openUntil) : now + ROOM_IDLE_TTL_MS
    );
  }

  /** Clean-up: delete a room (game, images, everything) nobody used for a while */
  async alarm(): Promise<void> {
    if (!this.roomId) return;
    if (this.openUntil && Date.now() >= this.openUntil) {
      await this.closeNow();
      return;
    }
    if (this.io.size > 0) {
      await this.setCleanupAlarm();
      return;
    }
    console.log(`Deleting idle room ${this.roomId}`);
    await this.deleteRoom();
  }

  /**
   * Close the game for good: tell everyone, disconnect them, delete
   * everything (game, images). Called by the host from the game or the home page.
   */
  async closeRoom(hostToken: string, ownerPassword: string): Promise<boolean> {
    if (!this.exists()) return false;
    const token = this.getMeta("hostToken");
    const owner = this.env.HOST_PASSWORD;
    const allowed =
      (!!token && !!hostToken && timingSafeEqual(hostToken, token)) ||
      (!!owner && !!ownerPassword && timingSafeEqual(ownerPassword, owner));
    if (!allowed) return false;
    await this.closeNow();
    return true;
  }

  private async closeNow(): Promise<void> {
    console.log(`Closing room ${this.roomId}`);
    for (const conn of Array.from(this.io.sockets.sockets.values())) {
      conn.emit("roomClosed");
      try {
        conn.ws.close(CLOSE_ROOM_CLOSED, "game closed by the host");
      } catch {
        // already closed
      }
      conn.markClosed();
    }
    await this.deleteRoom();
  }

  private async deleteRoom(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.openUntil && this.roomId) {
      try {
        await this.env.OPEN_GAMES.get(this.env.OPEN_GAMES.idFromName(OPEN_GAMES_NAME)).release(this.roomId);
      } catch (err) {
        // Its place frees itself at the game's latest end time
        console.error("Could not release the open game", err);
      }
    }
    await this.ctx.storage.deleteAll();
    // Empty tables again, so later requests get a clean "room not found"
    this.initStorage();
    this.roomId = null;
    this.openUntil = null;
    // Drop everything held in memory too (game, timers): the next request
    // starts a fresh instance, which finds no room.
    setTimeout(() => {
      try {
        this.ctx.abort("room deleted");
      } catch {
        // ignore
      }
    }, 100);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // /ws/<room>, /img/<room>/<id>
    const parts = url.pathname.split("/").filter(Boolean);

    // Data left from the single game that existed before rooms: delete it
    if (!this.exists() && this.blobs.read("snapshot")) {
      await this.deleteRoom();
      return new Response("Not found", { status: 404 });
    }

    if (parts[0] === "img") {
      return this.serveImage(parts[parts.length - 1]);
    }

    if (parts[0] === "ws") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket", { status: 426 });
      }
      if (url.origin !== this.origin) {
        this.origin = this.setMeta("origin", url.origin);
      }
      return this.acceptWebSocket(url, request);
    }

    return new Response("Not found", { status: 404 });
  }

  /**
   * Accept a browser WebSocket. Credentials arrive in the first message
   * ({"e":"__auth","d":{"k":..., "p":...}}) rather than in the URL, so the host
   * password never shows up in request logs. (Credentials in the URL are still
   * accepted from pages loaded before this change.)
   */
  private acceptWebSocket(url: URL, request: Request): Response {
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    server.accept();

    let conn: WsConnection | null = null;
    let settled = false;

    const authenticate = async (k: string, p: string, h = ""): Promise<void> => {
      if (settled) return;
      settled = true;
      clearTimeout(authTimer);
      if (p) {
        const allowed = await passwordAttemptAllowed(this.env.PASSWORD_LIMITER, request);
        // The browser may have left while we waited
        if (server.readyState !== WebSocket.READY_STATE_OPEN) return;
        if (!allowed) {
          // A temporary close code: the client keeps its credentials and retries later
          server.close(CLOSE_TRY_LATER, "too many password attempts");
          return;
        }
      }
      if (!this.exists()) {
        server.close(CLOSE_ROOM_NOT_FOUND, "room not found");
        return;
      }
      const hostPassword = this.env.HOST_PASSWORD;
      const hostToken = this.getMeta("hostToken");
      const isOwner = !!hostPassword && !!p && timingSafeEqual(p, hostPassword);
      const isHost = isOwner || (!!hostToken && !!h && timingSafeEqual(h, hostToken));
      const hasKey = !!k && timingSafeEqual(k, this.joinKey);
      if (!hostPassword && !hostToken && !hasKey) {
        server.close(CLOSE_NOT_CONFIGURED, "host password not configured");
        return;
      }
      if (!isHost && !hasKey) {
        server.close(CLOSE_UNAUTHORIZED, "unauthorized");
        return;
      }
      conn = this.io.addConnection(server, isHost, isOwner);
    };

    // Give the client a few seconds to send its credentials
    const authTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          server.close(CLOSE_UNAUTHORIZED, "no credentials");
        } catch {
          // already closed
        }
      }
    }, 10_000);

    const legacyK = url.searchParams.get("k");
    const legacyP = url.searchParams.get("p");
    if (legacyK !== null || legacyP !== null) void authenticate(legacyK ?? "", legacyP ?? "");

    server.addEventListener("message", (event) => {
      if (!conn) {
        if (settled || typeof event.data !== "string") return;
        try {
          const msg = JSON.parse(event.data);
          if (msg?.e === "__auth") {
            void authenticate(String(msg.d?.k ?? ""), String(msg.d?.p ?? ""), String(msg.d?.h ?? ""));
          }
        } catch {
          // ignore
        }
        return;
      }
      this.onMessage(conn, event.data);
    });
    const onClosed = () => {
      clearTimeout(authTimer);
      settled = true;
      if (conn) {
        conn.markClosed();
        this.scheduleSave();
      }
    };
    server.addEventListener("close", onClosed);
    server.addEventListener("error", onClosed);

    return new Response(null, { status: 101, webSocket: client });
  }


  /**
   * Replace the invitation link. Only a connection that logged in with the
   * host password may do this. Everyone who joined with the old link is
   * disconnected (their clients show the "private game" screen); their seats
   * stay, so opening the new link puts them back in the game.
   */
  private rotateJoinKey(conn: WsConnection): void {
    if (!conn.data.isHost) {
      conn.emit("permissionError", {
        message: "Only the host can create a new invitation link",
        code: "PERMISSION_DENIED",
        severity: "warning",
      });
      conn.emit("adminRotateJoinKeyAck", { success: false });
      return;
    }
    this.joinKey = this.setMeta("joinKey", randomToken());
    for (const other of Array.from(this.io.sockets.sockets.values())) {
      if (!other.data.isHost) {
        try {
          other.ws.close(CLOSE_UNAUTHORIZED, "invitation link replaced");
        } catch {
          // already closed
        }
        other.markClosed();
      }
    }
    this.broadcastRoomState();
    conn.emit("adminRotateJoinKeyAck", { success: true });
    this.scheduleSave();
  }

  // -------------------------------------------------------------- base deck

  private baseDeck(): DurableObjectStub<BaseDeck> {
    return this.env.BASE_DECK.get(this.env.BASE_DECK.idFromName(BASE_DECK_NAME));
  }

  private isAdminConnection(conn: WsConnection): boolean {
    const clientId = this.getClientId(conn.id);
    return !!clientId && !!this.gameManager.getPlayer(clientId)?.isAdmin;
  }

  /**
   * Before the game starts: if the players uploaded fewer images than needed,
   * add random images from the base deck to make up the difference, and tell
   * everyone how many were added.
   */
  private async fillFromBaseDeck(conn: WsConnection): Promise<void> {
    try {
      const rs = this.gameManager.getRoomState();
      if (rs.phase !== "DECK_BUILDING" || !this.isAdminConnection(conn)) return;
      const missing = this.gameManager.getMinDeckSize() - this.gameManager.getDeckSize();
      if (missing <= 0 || this.baseDeckSize === 0) return;

      const inDeck = this.gameManager.getDeckImageRefs();
      // Content hashes of the players' uploads, so the base deck doesn't add
      // a second copy of a picture that is already in the deck
      const hashes: string[] = [];
      for (const ref of inDeck) {
        const m = IMAGE_REF_RE.exec(ref);
        const bytes = m ? this.blobs.read(`img:${m[1]}`) : null;
        if (bytes) hashes.push(await sha256Hex(bytes));
      }
      const available = (
        await this.baseDeck().refs(hashes, this.gameManager.getDeckHashes())
      ).filter((r) => !inDeck.has(r.ref));
      // Not enough even with the base deck: leave it to the normal error message
      if (available.length < missing) return;

      // Random pick (Fisher–Yates on a copy)
      for (let i = available.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [available[i], available[j]] = [available[j], available[i]];
      }
      const added = this.gameManager.addBaseDeckImages(available.slice(0, missing));
      if (added > 0) {
        const he = this.gameManager.getRoomState().language === "he";
        this.io.emit("error", {
          message: he
            ? `לא היו מספיק תמונות, אז נוספו ${added} תמונות מחפיסת הבסיס`
            : `Not enough images, so ${added} images from the base deck were added`,
          code: "BASE_DECK_FILLED",
          severity: "info",
        });
      }
    } catch (err) {
      console.error("Could not fill from base deck", err);
    }
  }

  private scheduleBaseDeckBroadcast(): void {
    if (this.baseDeckBroadcastTimer) return;
    this.baseDeckBroadcastTimer = setTimeout(() => {
      this.baseDeckBroadcastTimer = null;
      this.broadcastRoomState();
    }, 500);
  }

  /** Open games never use the base deck: its pictures belong to the site owner */
  private async readBaseDeckSize(): Promise<void> {
    this.baseDeckSize = this.openUntil ? 0 : await this.baseDeck().count();
  }

  private async refreshBaseDeckSize(): Promise<void> {
    await this.readBaseDeckSize();
    this.scheduleBaseDeckBroadcast();
  }

  /** Base deck management: only the site owner (HOST_PASSWORD) */
  private async handleBaseDeckEvent(conn: WsConnection, event: string, data: any): Promise<void> {
    const ackEvent = `${event}Ack`;
    if (!conn.data.isOwner) {
      conn.emit(ackEvent, { success: false, error: "Only the site owner can manage the base deck" });
      return;
    }
    try {
      const deck = this.baseDeck();
      switch (event) {
        case "baseDeckUpload": {
          const uploadId = typeof data?.uploadId === "string" ? data.uploadId.slice(0, 64) : undefined;
          const decoded =
            typeof data?.imageData === "string"
              ? decodeImageDataUrl(data.imageData, GAME_CONSTANTS.MAX_IMAGE_SIZE)
              : null;
          if (!decoded) {
            conn.emit(ackEvent, { success: false, uploadId, error: "Invalid image" });
            return;
          }
          const phash = typeof data?.hash === "string" ? data.hash : null;
          const { duplicate } = await deck.add(decoded.bytes, decoded.mime, phash);
          await this.refreshBaseDeckSize();
          conn.emit(ackEvent, { success: true, uploadId, duplicate });
          return;
        }
        case "baseDeckSaveCurrent": {
          let added = 0;
          let duplicates = 0;
          for (const card of this.gameManager.getDeckCards()) {
            const m = IMAGE_REF_RE.exec(card.imageData);
            if (!m) continue; // already a base-deck image (or a local data URL)
            const meta = this.sql
              .exec<{ mime: string }>(`SELECT mime FROM images WHERE id = ?`, m[1])
              .toArray();
            const bytes = meta.length ? this.blobs.read(`img:${m[1]}`) : null;
            if (!bytes) continue;
            const result = await deck.add(bytes, meta[0].mime, card.hash);
            if (result.duplicate) duplicates++;
            else added++;
          }
          await this.refreshBaseDeckSize();
          conn.emit(ackEvent, { success: true, added, duplicates });
          return;
        }
        case "baseDeckList": {
          conn.emit(ackEvent, { success: true, images: await deck.list() });
          return;
        }
        case "baseDeckSetHash": {
          const ok =
            typeof data?.id === "string" &&
            typeof data?.hash === "string" &&
            (await deck.setPhash(data.id, data.hash));
          conn.emit(ackEvent, { success: !!ok, id: data?.id });
          return;
        }
        case "baseDeckDelete": {
          const id = typeof data?.id === "string" ? data.id : "";
          const removed = IMAGE_ID_RE.test(id) && (await deck.remove(id));
          await this.refreshBaseDeckSize();
          conn.emit(ackEvent, { success: removed, id });
          return;
        }
      }
    } catch (err) {
      console.error("Base deck error", err);
      conn.emit(ackEvent, { success: false, error: "Base deck error" });
    }
  }

  private onMessage(conn: WsConnection, raw: string | ArrayBuffer): void {
    if (typeof raw !== "string") return;
    let msg: { e?: unknown; d?: any };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.e !== "string") return;
    if (msg.e === "__ping") {
      // Connection heartbeat (lets the browser notice a dead connection)
      conn.emit("__pong");
      return;
    }
    if (msg.e.startsWith("__")) return;
    const event = msg.e;
    let data = msg.d;

    // Keep image bytes out of the game state: store them, pass a reference
    if (IMAGE_EVENTS.has(event) && data && typeof data.imageData === "string") {
      if (data.imageData.startsWith("data:")) {
        if (!this.hasRoomForImage()) {
          const message =
            this.gameManager.getRoomState().language === "he"
              ? "אין יותר מקום לתמונות במשחק הזה"
              : "This game has no room for more images";
          if (event === "uploadImage") {
            conn.emit("uploadImageAck", { success: false, error: message, uploadId: data.uploadId });
          } else {
            conn.emit("validationError", { message, code: "IMAGE_STORAGE_FULL", severity: "warning" });
          }
          return;
        }
        const ref = this.storeImage(data.imageData);
        if (ref) {
          data = { ...data, imageData: ref };
        } else if (event !== "uploadImage") {
          conn.emit("validationError", {
            message: "Invalid image: only JPEG, PNG, WebP and GIF up to 5MB are supported",
            code: "VALIDATION_ERROR",
            severity: "warning",
          });
          return;
        }
        // uploadImage with an invalid image: let the game reject it normally
      } else if (event !== "uploadImage") {
        // Only data URLs (or nothing) are accepted from clients
        conn.emit("validationError", {
          message: "Invalid image",
          code: "VALIDATION_ERROR",
          severity: "warning",
        });
        return;
      }
    }

    if (event === "adminRotateJoinKey") {
      this.rotateJoinKey(conn);
      return;
    }

    if (event === "adminCloseRoom") {
      if (conn.data.isHost) {
        void this.closeNow();
      } else {
        conn.emit("permissionError", {
          message: "Only the host can close the game",
          code: "PERMISSION_DENIED",
          severity: "warning",
        });
      }
      return;
    }

    if (BASE_DECK_EVENTS.has(event)) {
      void this.handleBaseDeckEvent(conn, event, data);
      return;
    }

    if (event === "startGame") {
      // Fill the deck from the base deck first (async), then start
      void this.fillFromBaseDeck(conn).finally(() => {
        conn.dispatch("startGame", data);
        this.scheduleSave();
      });
      return;
    }

    if (event === "deleteImage" || event === "deleteMyImages" || event === "adminNewDeck" || event === "adminResetGame") {
      this.gcRequested = true;
    }

    conn.dispatch(event, data);
    if (event !== "clientPing") this.scheduleSave();
  }
}
