/**
 * BaseDeck — the permanent "base deck": images that fill up a game's deck
 * when the players didn't upload enough.
 *
 * One Durable Object for the whole site (shared by all games). Games call it
 * over RPC; browsers load its images at /lib/<id>. Images are de-duplicated
 * by content, so uploading the same folder twice adds nothing new.
 */
import { DurableObject } from "cloudflare:workers";
import { BlobStore, randomToken, IMAGE_ID_RE, imageResponse } from "./blobStore.js";
import { isSimilarImage, IMAGE_HASH_PATTERN } from "../../server/src/game/imageHash.js";

export interface BaseDeckImage {
  id: string;
  url: string;
  /** Visual fingerprint; missing for images uploaded before fingerprints existed */
  hash: string | null;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export class BaseDeck extends DurableObject {
  private sql: SqlStorage;
  private blobs: BlobStore;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.sql = ctx.storage.sql;
    this.blobs = new BlobStore(this.sql);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL,
      hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL)`);
    // Visual fingerprint column (added later)
    const columns = this.sql.exec<{ name: string }>(`PRAGMA table_info(images)`).toArray();
    if (!columns.some((c) => c.name === "phash")) {
      this.sql.exec(`ALTER TABLE images ADD COLUMN phash TEXT`);
    }
  }

  private validPhash(phash?: string | null): string | null {
    return phash && IMAGE_HASH_PATTERN.test(phash) ? phash : null;
  }

  private allPhashes(): string[] {
    return this.sql
      .exec<{ phash: string }>(`SELECT phash FROM images WHERE phash IS NOT NULL`)
      .toArray()
      .map((r) => r.phash);
  }

  /** Add an image. Returns its reference; `duplicate` if it was already there. */
  async add(
    bytes: Uint8Array,
    mime: string,
    phash?: string | null
  ): Promise<{ ref: string | null; duplicate: boolean }> {
    const hash = await sha256Hex(bytes);
    const existing = this.sql
      .exec<{ id: string }>(`SELECT id FROM images WHERE hash = ?`, hash)
      .toArray();
    if (existing.length) return { ref: `/lib/${existing[0].id}`, duplicate: true };
    const fingerprint = this.validPhash(phash);
    // Same picture in another file (resized, recompressed, screenshot...)
    if (fingerprint && this.allPhashes().some((p) => isSimilarImage(p, fingerprint))) {
      return { ref: null, duplicate: true };
    }
    const id = randomToken(16);
    this.blobs.write(`lib:${id}`, bytes);
    this.sql.exec(
      `INSERT INTO images (id, mime, size, hash, created, phash) VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      mime,
      bytes.length,
      hash,
      Date.now(),
      fingerprint
    );
    return { ref: `/lib/${id}`, duplicate: false };
  }

  async count(): Promise<number> {
    return this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM images`).one().n;
  }

  async list(): Promise<BaseDeckImage[]> {
    return this.sql
      .exec<{ id: string; phash: string | null }>(`SELECT id, phash FROM images ORDER BY created`)
      .toArray()
      .map(({ id, phash }) => ({ id, url: `/lib/${id}`, hash: phash }));
  }

  /** Store the fingerprint of an older image (computed by the host's browser) */
  async setPhash(id: string, phash: string): Promise<boolean> {
    if (!IMAGE_ID_RE.test(id) || !this.validPhash(phash)) return false;
    this.sql.exec(`UPDATE images SET phash = ? WHERE id = ? AND phash IS NULL`, phash, id);
    return true;
  }

  /**
   * References of all images, for filling a game's deck. Images whose content
   * is already in the game (by hash) are left out, so the same picture can't
   * appear twice.
   */
  async refs(
    excludeHashes: string[] = [],
    excludePhashes: string[] = []
  ): Promise<{ ref: string; hash: string | null }[]> {
    const exclude = new Set(excludeHashes);
    return this.sql
      .exec<{ id: string; hash: string; phash: string | null }>(
        `SELECT id, hash, phash FROM images ORDER BY created`
      )
      .toArray()
      .filter((r) => !exclude.has(r.hash))
      .filter((r) => !excludePhashes.some((p) => isSimilarImage(p, r.phash)))
      .map((r) => ({ ref: `/lib/${r.id}`, hash: r.phash }));
  }

  async remove(id: string): Promise<boolean> {
    if (!IMAGE_ID_RE.test(id)) return false;
    const before = await this.count();
    this.sql.exec(`DELETE FROM images WHERE id = ?`, id);
    this.blobs.delete(`lib:${id}`);
    return (await this.count()) < before;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/lib/")) return new Response("Not found", { status: 404 });
    const id = url.pathname.slice("/lib/".length);
    if (!IMAGE_ID_RE.test(id)) return new Response("Not found", { status: 404 });
    const meta = this.sql.exec<{ mime: string }>(`SELECT mime FROM images WHERE id = ?`, id).toArray();
    const bytes = meta.length ? this.blobs.read(`lib:${id}`) : null;
    if (!bytes) return new Response("Not found", { status: 404 });
    return imageResponse(bytes, meta[0].mime);
  }
}
