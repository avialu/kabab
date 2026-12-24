import { useEffect, useState } from "react";

/**
 * Card images are downloaded whole, checked and decoded before they are shown.
 * A plain <img src> paints a photo from the top down while it downloads, and
 * stays cut in the middle if the connection drops.
 */
const MAX_CACHED = 80;
const RETRY_DELAYS_MS = [400, 1200, 3000];

interface Entry {
  promise: Promise<string>;
  url: string | null; // set once the image is ready to show
}
const cache = new Map<string, Entry>();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** False only when the file is recognised and its ending is missing */
async function isComplete(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  const tail = new Uint8Array(await blob.slice(-64).arrayBuffer());
  const endsWith = (...bytes: number[]) =>
    tail.some((_, i) => bytes.every((b, j) => tail[i + j] === b));
  if (head[0] === 0xff && head[1] === 0xd8) return endsWith(0xff, 0xd9); // JPEG
  if (head[0] === 0x89 && head[1] === 0x50) return endsWith(0x49, 0x45, 0x4e, 0x44); // PNG
  return true;
}

async function decode(url: string): Promise<void> {
  const img = new Image();
  img.src = url;
  await img.decode();
}

async function download(src: string): Promise<string> {
  if (src.startsWith("data:")) {
    await decode(src).catch(() => {});
    return src;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      // After a failure skip the browser cache, which may hold the broken copy
      const res = await fetch(src, attempt ? { cache: "reload" } : undefined);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!(await isComplete(blob))) throw new Error("incomplete image");
      const url = URL.createObjectURL(blob);
      await decode(url);
      return url;
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length) {
        console.warn("Card image failed to load", src, err);
        return src; // let the browser show whatever it can
      }
      await wait(RETRY_DELAYS_MS[attempt]);
    }
  }
}

function load(src: string): Entry {
  let entry = cache.get(src);
  if (entry) {
    cache.delete(src); // re-inserted below: the map is ordered by last use
  } else {
    const created: Entry = { url: null, promise: download(src) };
    void created.promise.then((url) => (created.url = url));
    entry = created;
  }
  cache.set(src, entry);
  if (cache.size > MAX_CACHED) {
    const [oldSrc, old] = cache.entries().next().value as [string, Entry];
    cache.delete(oldSrc);
    if (old.url?.startsWith("blob:")) URL.revokeObjectURL(old.url);
  }
  return entry;
}

export function preloadCardImages(sources: string[]): void {
  sources.filter(Boolean).forEach(load);
}

/** The URL to show, or null while the image isn't ready yet */
export function useCardImage(src: string): string | null {
  const [ready, setReady] = useState<{ src: string; url: string } | null>(null);
  useEffect(() => {
    if (!src) return;
    let current = true;
    void load(src).promise.then((url) => current && setReady({ src, url }));
    return () => {
      current = false;
    };
  }, [src]);
  return ready?.src === src ? ready.url : cache.get(src)?.url ?? null;
}
