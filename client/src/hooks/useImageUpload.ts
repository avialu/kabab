import { useCallback, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import { resizeAndCompressImages } from "../utils/imageResize";
import { uploadImageWithRetry } from "../utils/uploadRetry";

export type UploadPhase = "idle" | "picking" | "preparing" | "uploading" | "done";

export interface UploadState {
  phase: UploadPhase;
  done: number;
  total: number;
  added: number;
  duplicates: number;
  failed: number;
  tooBig: number;
  unsupported: number;
  tooMany: number;
}

const IDLE: UploadState = {
  phase: "idle",
  done: 0,
  total: 0,
  added: 0,
  duplicates: 0,
  failed: 0,
  tooBig: 0,
  unsupported: 0,
  tooMany: 0,
};
const PARALLEL_UPLOADS = 3;
/**
 * The server allows 100 actions per player per 10 seconds and silently drops
 * the rest (the upload then times out and fails). Starting at most one upload
 * every 220ms keeps a big upload under half of that.
 */
const MIN_GAP_MS = 220;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DONE_VISIBLE_MS = 3500;

/**
 * Picking photos, preparing them and uploading them, with a visible state at
 * every step. Phones can take a long time after "Done" in the photo picker
 * (photos come down from iCloud / Google Photos) and the page gets no event
 * until they arrive, so the "picking" state is shown from the moment the
 * picker opens until the files arrive or the picker is cancelled.
 */
export function useImageUpload({
  socket,
  fallbackUpload,
}: {
  socket?: Socket | null;
  /** Used when there's no live socket (e.g. LAN fallback) */
  fallbackUpload: (imageData: string) => void;
}) {
  const [state, setState] = useState<UploadState>(IDLE);
  const busy = useRef(false);
  const doneTimer = useRef<ReturnType<typeof setTimeout>>();
  const maxFilesRef = useRef(Infinity);

  const reset = useCallback(() => {
    clearTimeout(doneTimer.current);
    busy.current = false;
    setState(IDLE);
  }, []);

  /** Open the picker. maxFiles: how many more this player may upload */
  const pick = useCallback(
    (input: HTMLInputElement | null, maxFiles = Infinity) => {
      if (!input || busy.current) return;
      clearTimeout(doneTimer.current);
      maxFilesRef.current = maxFiles;
      // Picker closed without choosing (Chrome, Safari 16.4+)
      input.addEventListener(
        "cancel",
        () => {
          if (!busy.current) setState(IDLE);
        },
        { once: true }
      );
      setState({ ...IDLE, phase: "picking" });
      input.click();
    },
    []
  );

  const handleChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const all = Array.from(e.target.files ?? []);
      e.target.value = ""; // allow choosing the same files again
      if (all.length === 0) return setState(IDLE);
      if (busy.current) return;
      busy.current = true;

      const files = all.slice(0, Math.max(0, maxFilesRef.current));
      const result = { ...IDLE, total: files.length, tooMany: all.length - files.length };
      const show = (phase: UploadPhase) => setState({ ...result, phase });

      try {
        show("preparing");
        const prepared = await resizeAndCompressImages(files, () => {
          result.done++;
          show("preparing");
        });

        const ready = prepared.filter((r) => !r.error && r.imageData);
        result.tooBig = prepared.filter((r) => r.problem === "tooBig").length;
        result.unsupported = prepared.filter((r) => r.problem === "unsupported").length;
        result.failed = prepared.length - ready.length - result.tooBig - result.unsupported;
        result.done = 0;
        result.total = ready.length;
        show("uploading");

        let next = 0;
        let nextSlot = 0;
        const worker = async () => {
          while (next < ready.length) {
            const { imageData } = ready[next++];
            const now = Date.now();
            const delay = Math.max(0, nextSlot - now);
            nextSlot = Math.max(now, nextSlot) + MIN_GAP_MS;
            await wait(delay);
            try {
              if (socket?.connected) {
                await uploadImageWithRetry(socket, imageData);
              } else {
                fallbackUpload(imageData);
              }
              result.added++;
            } catch (err) {
              if ((err as { duplicate?: boolean })?.duplicate) result.duplicates++;
              else result.failed++;
            }
            result.done++;
            show("uploading");
          }
        };
        await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, worker));
      } catch (err) {
        console.error("Upload error:", err);
        result.failed = Math.max(result.failed, result.total - result.added - result.duplicates);
      } finally {
        busy.current = false;
        show("done");
        // A clean upload closes by itself; problems stay until dismissed
        if (!result.failed && !result.tooBig && !result.unsupported && !result.tooMany) {
          doneTimer.current = setTimeout(() => setState(IDLE), DONE_VISIBLE_MS);
        }
      }
    },
    [socket, fallbackUpload]
  );

  return { state, pick, handleChange, dismiss: reset, busy: state.phase !== "idle" && state.phase !== "done" };
}
