/**
 * Save/restore the in-memory game (GameManager and friends) as JSON, so a game
 * survives the Durable Object being evicted from memory when nobody is
 * connected (e.g. all phones are locked for a while).
 */
import { GameManager } from "../../server/src/game/GameManager.js";
import { Player } from "../../server/src/game/Player.js";
import { DeckManager } from "../../server/src/game/DeckManager.js";

const CLASSES: Record<string, { prototype: object }> = {
  GameManager,
  Player,
  DeckManager,
};

function classNameOf(value: object): string | null {
  for (const [name, cls] of Object.entries(CLASSES)) {
    if (Object.getPrototypeOf(value) === cls.prototype) return name;
  }
  return null;
}

function encode(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(encode);
  if (value instanceof Map) {
    return { __t: "Map", v: Array.from(value.entries()).map(([k, v]) => [encode(k), encode(v)]) };
  }
  if (value instanceof Set) {
    return { __t: "Set", v: Array.from(value.values()).map(encode) };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "function") continue;
    out[k] = encode(v);
  }
  const cls = classNameOf(value);
  return cls ? { __t: cls, v: out } : out;
}

function decode(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(decode);
  const obj = value as Record<string, unknown>;
  if (typeof obj.__t === "string") {
    if (obj.__t === "Map") {
      return new Map((obj.v as [unknown, unknown][]).map(([k, v]) => [decode(k), decode(v)]));
    }
    if (obj.__t === "Set") {
      return new Set((obj.v as unknown[]).map(decode));
    }
    const cls = CLASSES[obj.__t];
    if (!cls) throw new Error(`Unknown class in snapshot: ${obj.__t}`);
    const instance = Object.create(cls.prototype);
    for (const [k, v] of Object.entries(obj.v as Record<string, unknown>)) {
      instance[k] = decode(v);
    }
    return instance;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = decode(v);
  return out;
}

export function serializeGame(gm: GameManager): string {
  return JSON.stringify({ version: 1, game: encode(gm) });
}

export function deserializeGame(json: string): GameManager {
  const parsed = JSON.parse(json) as { version: number; game: unknown };
  if (parsed.version !== 1) throw new Error("Unsupported snapshot version");
  const gm = decode(parsed.game);
  if (!(gm instanceof GameManager)) throw new Error("Snapshot is not a game");
  // Nobody is connected right after a restore; players come back via "reconnect"
  (gm as any).phaseTransitionLock = false;
  for (const player of (gm as any).state.players.values() as Iterable<Player>) {
    player.disconnect();
  }
  return gm;
}
