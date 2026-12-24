/**
 * Image references.
 *
 * In local/LAN mode images are kept in memory as data URLs ("data:image/...").
 * In online (Cloudflare) mode the Durable Object stores the image bytes in its
 * own storage and the game state only holds a short reference path such as
 * "/img/<room>/<id>" (older games: "/img/<id>"), which the browser loads like
 * any other image URL.
 * "/lib/<id>" references point to the permanent base deck (shared library).
 */
export const IMAGE_REF_PATTERN =
  /^\/(?:img\/(?:[a-z0-9]{4,16}\/)?|lib\/)[A-Za-z0-9_-]{16,64}$/;

/** uploadedBy value for cards that came from the permanent base deck */
export const BASE_DECK_UPLOADER = "__base__";

export function isImageRef(value: string): boolean {
  return IMAGE_REF_PATTERN.test(value);
}
