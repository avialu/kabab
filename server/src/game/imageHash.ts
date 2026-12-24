/**
 * Visual fingerprints (perceptual hash, "pHash") for spotting duplicate images.
 *
 * The browser shrinks each image to 32×32 grey pixels, takes the low
 * frequencies of its DCT (the overall structure of the picture) and writes 64
 * bits as 16 hex characters (client/src/utils/imageHash.ts). The same picture
 * gives (almost) the same fingerprint even after resizing, recompression or a
 * screenshot, so fingerprints that differ in only a few bits are treated as the
 * same image. Unrelated pictures differ in about half of the bits (~32).
 */
export const IMAGE_HASH_PATTERN = /^[0-9a-f]{16}$/;

/** Max differing bits (of 64) for two images to count as the same picture */
export const SIMILAR_IMAGE_MAX_DISTANCE = 8;

export function hashDistance(a: string, b: string): number {
  let distance = 0;
  for (let i = 0; i < 16; i += 4) {
    let x = parseInt(a.slice(i, i + 4), 16) ^ parseInt(b.slice(i, i + 4), 16);
    while (x) {
      distance += x & 1;
      x >>= 1;
    }
  }
  return distance;
}

export function isSimilarImage(a?: string | null, b?: string | null): boolean {
  if (!a || !b || !IMAGE_HASH_PATTERN.test(a) || !IMAGE_HASH_PATTERN.test(b)) return false;
  return hashDistance(a, b) <= SIMILAR_IMAGE_MAX_DISTANCE;
}
