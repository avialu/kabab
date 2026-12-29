/**
 * Cloudflare Worker entry point.
 *
 * Static files (the built React client) are served directly by Workers Assets.
 * Only these paths reach this code (see "run_worker_first" in wrangler.jsonc):
 *   /ws/<room>         WebSocket connection to a game  -> that game's GameRoom
 *   /img/<room>/<id>   stored card / avatar images     -> that game's GameRoom
 *   /lib/*             base deck images                -> BaseDeck
 *   /api/rooms         create a new game (a password is optional)
 *   /api/rooms/<room>/close   close a game for good (its host)
 *   /api/*             small info endpoints
 */
import type { Env } from "./GameRoom.js";
import { ROOM_ID_RE } from "./GameRoom.js";
import { randomToken } from "./blobStore.js";
import { OPEN_GAMES_NAME } from "./OpenGames.js";
import { passwordAttemptAllowed } from "./passwordLimit.js";

export { GameRoom } from "./GameRoom.js";
export { BaseDeck } from "./BaseDeck.js";
export { OpenGames } from "./OpenGames.js";

const ROOM_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"; // no look-alikes (l/1, o/0)

function newRoomId(length = 10): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < Math.max(ab.length, bb.length); i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

function room(env: Env, roomId: string) {
  return env.GAME_ROOM.get(env.GAME_ROOM.idFromName(roomId));
}

const tooManyAttempts = () => Response.json({ error: "too_many_attempts" }, { status: 429 });

/**
 * POST /api/rooms {password?} -> {roomId, hostToken}
 * Without a password the game is "open": anyone may create one, within the limits
 * in OpenGames.ts and GameRoom.ts. A wrong password is refused, not ignored.
 */
async function createRoom(request: Request, env: Env): Promise<Response> {
  if (!(await passwordAttemptAllowed(env.PASSWORD_LIMITER, request))) return tooManyAttempts();
  let password = "";
  try {
    password = String(((await request.json()) as { password?: unknown }).password ?? "");
  } catch {
    // fall through
  }
  const allowed = [env.CREATOR_PASSWORD, env.HOST_PASSWORD].filter((p): p is string => !!p);
  const open = !password;
  if (!open && !allowed.some((p) => timingSafeEqual(password, p))) {
    return Response.json({ error: "wrong_password" }, { status: 401 });
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const roomId = newRoomId();
    const hostToken = randomToken(24);
    const openGames = env.OPEN_GAMES.get(env.OPEN_GAMES.idFromName(OPEN_GAMES_NAME));
    if (open && !(await openGames.reserve(roomId))) {
      return Response.json({ error: "no_open_places" }, { status: 503 });
    }
    if (await room(env, roomId).createRoom(roomId, hostToken, open)) {
      return Response.json({ roomId, hostToken });
    }
    if (open) await openGames.release(roomId);
  }
  return Response.json({ error: "try_again" }, { status: 500 });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);

    // /ws/<room>
    if (parts[0] === "ws" && parts.length === 2) {
      if (!ROOM_ID_RE.test(parts[1])) return new Response("Not found", { status: 404 });
      return room(env, parts[1]).fetch(request);
    }

    // /img/<room>/<id>
    if (parts[0] === "img" && parts.length === 3) {
      if (!ROOM_ID_RE.test(parts[1])) return new Response("Not found", { status: 404 });
      return room(env, parts[1]).fetch(request);
    }

    if (url.pathname.startsWith("/lib/")) {
      const deck = env.BASE_DECK.get(env.BASE_DECK.idFromName("library"));
      return deck.fetch(request);
    }

    if (url.pathname === "/api/rooms" && request.method === "POST") {
      return createRoom(request, env);
    }

    // POST /api/rooms/<room>/close {hostToken | password}
    if (parts[0] === "api" && parts[1] === "rooms" && parts[3] === "close" && request.method === "POST") {
      const roomId = parts[2] ?? "";
      if (!ROOM_ID_RE.test(roomId)) return new Response("Not found", { status: 404 });
      let body: { hostToken?: unknown; password?: unknown } = {};
      try {
        body = await request.json();
      } catch {
        // empty body
      }
      if (body.password && !(await passwordAttemptAllowed(env.PASSWORD_LIMITER, request))) {
        return tooManyAttempts();
      }
      const closed = await room(env, roomId).closeRoom(
        String(body.hostToken ?? ""),
        String(body.password ?? "")
      );
      return Response.json({ closed }, { status: closed ? 200 : 403 });
    }

    if (url.pathname === "/api/server-info") {
      // No invitation key here: the full share link arrives over the
      // (authenticated) WebSocket in the room state.
      return Response.json({ serverUrl: url.origin });
    }

    if (url.pathname === "/api/health" || url.pathname === "/ping") {
      return Response.json({ status: "healthy" });
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
