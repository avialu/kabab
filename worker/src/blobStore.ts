/**
 * Binary storage on top of a Durable Object's SQLite database.
 * Values are split into 1 MB chunks (SQLite rows are limited to 2 MB).
 */
const CHUNK_SIZE = 1024 * 1024;

export class BlobStore {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS blobs (
      id TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, idx))`);
  }

  write(id: string, bytes: Uint8Array): void {
    this.sql.exec(`DELETE FROM blobs WHERE id = ?`, id);
    for (let i = 0, idx = 0; i < bytes.length || idx === 0; i += CHUNK_SIZE, idx++) {
      this.sql.exec(
        `INSERT INTO blobs (id, idx, data) VALUES (?, ?, ?)`,
        id,
        idx,
        bytes.subarray(i, i + CHUNK_SIZE)
      );
    }
  }

  read(id: string): Uint8Array | null {
    const rows = this.sql
      .exec<{ data: ArrayBuffer }>(`SELECT data FROM blobs WHERE id = ? ORDER BY idx`, id)
      .toArray();
    if (!rows.length) return null;
    const parts = rows.map((r) => new Uint8Array(r.data));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  }

  delete(id: string): void {
    this.sql.exec(`DELETE FROM blobs WHERE id = ?`, id);
  }
}

export function randomToken(bytes = 18): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return btoa(String.fromCharCode(...buf))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;

/** Decode an image data URL. Returns null if it is not a supported image or too big. */
export function decodeImageDataUrl(
  dataUrl: string,
  maxBytes: number
): { mime: string; bytes: Uint8Array } | null {
  const m = DATA_URL_RE.exec(dataUrl);
  if (!m) return null;
  const mime = m[1] === "image/jpg" ? "image/jpeg" : m[1];
  let binary: string;
  try {
    binary = atob(m[2].replace(/\s/g, ""));
  } catch {
    return null;
  }
  if (binary.length === 0 || binary.length > maxBytes) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { mime, bytes };
}

export const IMAGE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

export function imageResponse(bytes: Uint8Array, mime: string): Response {
  return new Response(bytes, {
    headers: {
      "Content-Type": mime,
      // Image ids are random and never reused, so the content never changes
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
