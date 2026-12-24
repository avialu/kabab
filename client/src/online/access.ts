/**
 * Online mode (Cloudflare): which game ("room") this page is for, and the
 * credentials this browser has for it. Everything lives in localStorage so a
 * phone that locks or reloads can reconnect without asking again.
 *
 * - Invitation key (per room): players get in with the link /r/<room>?k=<key>.
 * - Host token (per room): given to whoever created the room; makes them its host.
 * - Owner password (one for the site): host in every room, manages the base deck.
 * - Creator password (one for the site): lets friends create rooms.
 *
 * In local/LAN mode (the default build) none of this is used.
 */

export const IS_ONLINE = import.meta.env.VITE_TRANSPORT === "ws";

/** Room of the single game that existed before separate rooms (now removed) */
export const LEGACY_ROOM_ID = "main";

const KEYS = {
  joinKey: (room: string) => `kabab-joinKey:${room}`,
  hostToken: (room: string) => `kabab-hostToken:${room}`,
  authError: (room: string) => `kabab-authError:${room}`,
  OWNER_PASSWORD: "kabab-hostPassword",
  CREATOR_PASSWORD: "kabab-creatorPassword",
  ROOMS: "kabab-rooms",
} as const;

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // ignore (private mode etc.)
  }
}

/** Room id from the address (/r/<room>), or null on the home page */
export function getRoomIdFromPath(): string | null {
  const m = /^\/r\/([a-z0-9]{4,16})\/?$/.exec(window.location.pathname);
  return m ? m[1] : null;
}

/** The room this page is connected to (set once at startup) */
let currentRoom: string = LEGACY_ROOM_ID;
export function setCurrentRoom(room: string): void {
  currentRoom = room;
}
export function getCurrentRoom(): string {
  return currentRoom;
}

export interface KnownRoom {
  id: string;
  /** This browser created the room (has its host token) */
  isHost: boolean;
  lastVisited: number;
}

function readRooms(): KnownRoom[] {
  try {
    const list = JSON.parse(safeGet(KEYS.ROOMS) ?? "[]");
    return Array.isArray(list) ? list.filter((r) => r && typeof r.id === "string") : [];
  } catch {
    return [];
  }
}

function writeRooms(list: KnownRoom[]): void {
  safeSet(KEYS.ROOMS, JSON.stringify(list.slice(0, 30)));
}

/**
 * Read an invitation key from the URL (?k=...), remember it for this room,
 * and remove it from the address bar so it does not end up in screenshots.
 */
export function captureJoinKeyFromUrl(room: string): void {
  const url = new URL(window.location.href);
  const k = url.searchParams.get("k");
  if (k) {
    safeSet(KEYS.joinKey(room), k);
    safeSet(KEYS.authError(room), null);
    url.searchParams.delete("k");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
}

export const access = {
  getJoinKey: (room = currentRoom) => safeGet(KEYS.joinKey(room)),
  getHostToken: (room = currentRoom) => safeGet(KEYS.hostToken(room)),
  setHostToken: (room: string, token: string) => safeSet(KEYS.hostToken(room), token),
  getHostPassword: () => safeGet(KEYS.OWNER_PASSWORD),
  setHostPassword: (p: string, room = currentRoom) => {
    safeSet(KEYS.OWNER_PASSWORD, p);
    safeSet(KEYS.authError(room), null);
  },
  getCreatorPassword: () => safeGet(KEYS.CREATOR_PASSWORD) ?? safeGet(KEYS.OWNER_PASSWORD),
  setCreatorPassword: (p: string | null) => safeSet(KEYS.CREATOR_PASSWORD, p),
  /** May act as host here: created this room, or has the owner password */
  isHost: (room = currentRoom) =>
    !!(safeGet(KEYS.hostToken(room)) || safeGet(KEYS.OWNER_PASSWORD)),
  isOwner: () => !!safeGet(KEYS.OWNER_PASSWORD),
  hasAccess: (room = currentRoom) => !!(access.getJoinKey(room) || access.isHost(room)),
  /** Called when the server rejected our credentials for this room. */
  reject: (reason: string, room = currentRoom) => {
    safeSet(KEYS.joinKey(room), null);
    safeSet(KEYS.hostToken(room), null);
    safeSet(KEYS.OWNER_PASSWORD, null);
    safeSet(KEYS.authError(room), reason);
  },
  getAuthError: (room = currentRoom) => safeGet(KEYS.authError(room)),

  /** Rooms this browser has visited or created (for the home page) */
  listRooms: (): KnownRoom[] => readRooms().sort((a, b) => b.lastVisited - a.lastVisited),
  rememberRoom: (room: string) => {
    const list = readRooms().filter((r) => r.id !== room);
    list.unshift({ id: room, isHost: !!safeGet(KEYS.hostToken(room)), lastVisited: Date.now() });
    writeRooms(list);
  },
  forgetRoom: (room: string) => {
    writeRooms(readRooms().filter((r) => r.id !== room));
    safeSet(KEYS.joinKey(room), null);
    safeSet(KEYS.hostToken(room), null);
    safeSet(KEYS.authError(room), null);
  },
};
