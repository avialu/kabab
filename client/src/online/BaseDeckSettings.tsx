import { useEffect, useRef, useState } from "react";
import { nanoid } from "nanoid";
import { IS_ONLINE, access } from "./access";
import { WsSocket } from "./wsSocket";
import { resizeAndCompressImage } from "../utils/imageResize";
import { computeImageHash } from "../utils/imageHash";

/**
 * Online mode, host device only: manage the permanent base deck — images
 * that fill up the deck automatically when the players didn't upload enough.
 * Tip: on a computer you can select a whole folder of images at once.
 */

type Ack = { success: boolean; [key: string]: any };

/** Send an event and wait for its "<event>Ack" answer (optionally matched by uploadId) */
function request(event: string, data?: Record<string, unknown>, timeoutMs = 30000): Promise<Ack> {
  return new Promise((resolve, reject) => {
    const socket = WsSocket.current;
    if (!socket) return reject(new Error("Not connected"));
    const uploadId = data?.uploadId;
    const timer = setTimeout(() => {
      socket.off(`${event}Ack`, onAck);
      reject(new Error("Timeout"));
    }, timeoutMs);
    const onAck = (ack: Ack) => {
      if (uploadId && ack?.uploadId !== uploadId) return;
      clearTimeout(timer);
      socket.off(`${event}Ack`, onAck);
      resolve(ack);
    };
    socket.on(`${event}Ack`, onAck);
    socket.emit(event, data);
  });
}

export function BaseDeckSettings({
  language,
  baseDeckSize,
  deckSize,
}: {
  language: string;
  baseDeckSize: number;
  deckSize: number;
}) {
  const he = language === "he";
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [images, setImages] = useState<{ id: string; url: string; hash: string | null }[] | null>(
    null
  );
  const cancelled = useRef(false);

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  if (!IS_ONLINE || !access.isOwner()) return null;

  const t = he
    ? {
        title: "🗂️ חפיסת בסיס",
        desc: "תמונות קבועות שמשלימות את החפיסה אוטומטית אם השחקנים לא העלו מספיק. במחשב אפשר לבחור תיקייה שלמה בבת אחת (Ctrl+A).",
        count: (n: number) => `${n} תמונות בחפיסת הבסיס`,
        upload: "העלה תמונות לחפיסת הבסיס",
        uploading: (i: number, n: number) => `מעלה ${i}/${n}...`,
        uploaded: (a: number, d: number, f: number) =>
          `הועלו ${a} תמונות${d ? `, ${d} כבר היו שם` : ""}${f ? `, ${f} נכשלו` : ""}.`,
        saveCurrent: "שמור את החפיסה הנוכחית בחפיסת הבסיס",
        saved: (a: number, d: number) => `נוספו ${a} תמונות${d ? ` (${d} כבר היו שם)` : ""}.`,
        show: "הצג תמונות",
        hide: "הסתר תמונות",
        remove: "מחק",
        error: "משהו השתבש. נסו שוב.",
      }
    : {
        title: "🗂️ Base deck",
        desc: "Permanent images that automatically fill the deck when players didn't upload enough. On a computer you can select a whole folder at once (Ctrl+A).",
        count: (n: number) => `${n} images in the base deck`,
        upload: "Upload images to the base deck",
        uploading: (i: number, n: number) => `Uploading ${i}/${n}...`,
        uploaded: (a: number, d: number, f: number) =>
          `Uploaded ${a} images${d ? `, ${d} were already there` : ""}${f ? `, ${f} failed` : ""}.`,
        saveCurrent: "Save the current deck to the base deck",
        saved: (a: number, d: number) => `Added ${a} images${d ? ` (${d} were already there)` : ""}.`,
        show: "Show images",
        hide: "Hide images",
        remove: "Delete",
        error: "Something went wrong. Please try again.",
      };

  const uploadFiles = async (files: FileList) => {
    setBusy(true);
    let added = 0;
    let duplicates = 0;
    let failed = 0;
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    for (let i = 0; i < list.length; i++) {
      if (cancelled.current) return;
      setMessage(t.uploading(i + 1, list.length));
      try {
        const imageData = await resizeAndCompressImage(list[i]);
        const hash = await computeImageHash(imageData);
        const uploadId = nanoid();
        let ack: Ack | null = null;
        for (let attempt = 0; attempt < 3 && !ack?.success; attempt++) {
          try {
            ack = await request("baseDeckUpload", hash ? { imageData, uploadId, hash } : { imageData, uploadId });
          } catch {
            ack = null;
          }
        }
        if (ack?.success) {
          if (ack.duplicate) duplicates++;
          else added++;
        } else {
          failed++;
        }
      } catch {
        failed++;
      }
    }
    setBusy(false);
    setMessage(t.uploaded(added, duplicates, failed));
    if (images) await loadImages();
  };

  const saveCurrent = async () => {
    setBusy(true);
    try {
      const ack = await request("baseDeckSaveCurrent", undefined, 120000);
      setMessage(ack.success ? t.saved(ack.added, ack.duplicates) : t.error);
    } catch {
      setMessage(t.error);
    }
    setBusy(false);
    if (images) await loadImages();
  };

  const loadImages = async () => {
    try {
      const ack = await request("baseDeckList");
      if (ack.success) setImages(ack.images);
    } catch {
      setMessage(t.error);
    }
  };

  /** Older images have no fingerprint yet: compute it from the shown thumbnail */
  const fingerprintIfMissing = (img: { id: string; hash: string | null }, el: HTMLImageElement) => {
    if (img.hash) return;
    void computeImageHash(el).then((hash) => {
      if (!hash) return;
      img.hash = hash;
      void request("baseDeckSetHash", { id: img.id, hash }).catch(() => {});
    });
  };

  const removeImage = async (id: string) => {
    try {
      const ack = await request("baseDeckDelete", { id });
      if (ack.success) setImages((prev) => prev?.filter((img) => img.id !== id) ?? null);
    } catch {
      setMessage(t.error);
    }
  };

  return (
    <div
      style={{
        marginBottom: "1.5rem",
        padding: "1rem",
        background: "rgba(255, 255, 255, 0.1)",
        borderRadius: "8px",
      }}
    >
      <h3 style={{ marginBottom: "0.5rem" }}>{t.title}</h3>
      <p style={{ fontSize: "0.85rem", opacity: 0.8, marginBottom: "0.5rem" }}>{t.desc}</p>
      <p style={{ fontWeight: 600, marginBottom: "0.75rem" }}>{t.count(baseDeckSize)}</p>

      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files?.length) void uploadFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          {t.upload}
        </button>
        {deckSize > 0 && (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={saveCurrent}>
            {t.saveCurrent}
          </button>
        )}
        {baseDeckSize > 0 && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => (images ? setImages(null) : void loadImages())}
          >
            {images ? t.hide : t.show}
          </button>
        )}
      </div>
      {message && <p style={{ marginTop: "0.5rem" }}>{message}</p>}

      {images && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(80px, 1fr))",
            gap: "0.5rem",
            marginTop: "0.75rem",
          }}
        >
          {images.map((img) => (
            <div key={img.id} style={{ position: "relative" }}>
              <img
                src={img.url}
                onLoad={(e) => fingerprintIfMissing(img, e.currentTarget)}
                loading="lazy"
                decoding="async"
                alt=""
                style={{ width: "100%", aspectRatio: "2 / 3", objectFit: "cover", borderRadius: 6 }}
              />
              <button
                type="button"
                title={t.remove}
                aria-label={t.remove}
                onClick={() => void removeImage(img.id)}
                style={{
                  position: "absolute",
                  top: 4,
                  insetInlineEnd: 4,
                  width: 26,
                  height: 26,
                  minWidth: 0,
                  padding: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 13,
                  lineHeight: 1,
                  borderRadius: "50%",
                  border: "none",
                  background: "rgba(0,0,0,0.65)",
                  color: "#fff",
                  cursor: "pointer",
                }}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
