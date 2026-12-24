/**
 * Visual fingerprint of an image (perceptual hash, 64 bits as 16 hex chars).
 * The server compares fingerprints to spot the same picture uploaded twice,
 * even by different phones (which resize and compress the same photo
 * differently). See server/src/game/imageHash.ts.
 *
 * Method (classic "pHash"): shrink to 32×32 grey, take the 2-D DCT, keep the
 * 8×8 lowest frequencies (the overall structure of the picture), and set a bit
 * for each one that is above their median.
 */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load image"));
    img.src = src;
  });
}

const N = 32;
// cos((2x+1)·u·π / 2N), precomputed
const COS: number[][] = Array.from({ length: 8 }, (_, u) =>
  Array.from({ length: N }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N)))
);

/** Shrink step by step (halving), so every pixel counts, then to N×N grey */
function toGrey(img: HTMLImageElement): number[] | null {
  let current: CanvasImageSource = img;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (!w || !h) return null;
  while (w > N * 2 || h > N * 2) {
    w = Math.max(N, Math.round(w / 2));
    h = Math.max(N, Math.round(h / 2));
    const step = document.createElement("canvas");
    step.width = w;
    step.height = h;
    const sctx = step.getContext("2d");
    if (!sctx) return null;
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = "high";
    sctx.drawImage(current, 0, 0, w, h);
    current = step;
  }
  const canvas = document.createElement("canvas");
  canvas.width = N;
  canvas.height = N;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(current, 0, 0, N, N);
  const { data } = ctx.getImageData(0, 0, N, N);
  const grey: number[] = [];
  for (let i = 0; i < data.length; i += 4) {
    grey.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  }
  return grey;
}

/**
 * Returns null when no reliable fingerprint can be made (e.g. an almost
 * plain image, where unrelated pictures would look "the same").
 */
export async function computeImageHash(source: string | HTMLImageElement): Promise<string | null> {
  try {
    const img = typeof source === "string" ? await loadImage(source) : source;
    const grey = toGrey(img);
    if (!grey) return null;
    if (Math.max(...grey) - Math.min(...grey) < 12) return null;

    // Low-frequency 8×8 block of the 2-D DCT
    const coeffs: number[] = [];
    for (let u = 0; u < 8; u++) {
      for (let v = 0; v < 8; v++) {
        let sum = 0;
        for (let y = 0; y < N; y++) {
          const cy = COS[u][y];
          for (let x = 0; x < N; x++) sum += grey[y * N + x] * cy * COS[v][x];
        }
        coeffs.push(sum);
      }
    }
    // Compare against the median, leaving out the overall brightness (0,0)
    const sorted = coeffs.slice(1).sort((a, b) => a - b);
    const median = (sorted[31] + sorted[32]) / 2;
    let hex = "";
    for (let i = 0; i < 64; i += 4) {
      let nibble = 0;
      for (let j = 0; j < 4; j++) nibble = (nibble << 1) | (coeffs[i + j] > median ? 1 : 0);
      hex += nibble.toString(16);
    }
    return hex;
  } catch {
    return null;
  }
}
