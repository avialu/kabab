import { createPortal } from "react-dom";
import type { UploadState } from "../hooks/useImageUpload";
import type { TranslateFunction } from "../i18n";

/**
 * What's happening with the photos the player chose. While working it covers
 * the screen, so repeated taps don't do anything; the result is a short note.
 */
export function UploadStatus({
  state,
  onDismiss,
  t,
}: {
  state: UploadState;
  onDismiss: () => void;
  t: TranslateFunction;
}) {
  if (state.phase === "idle") return null;

  if (state.phase === "done") {
    const lines = [
      state.added > 0 && t("upload.added", { count: state.added }),
      state.duplicates > 0 && t("upload.duplicates", { count: state.duplicates }),
      state.failed > 0 && t("upload.failed", { count: state.failed }),
      state.tooBig > 0 && t("upload.tooBig", { count: state.tooBig }),
      state.unsupported > 0 && t("upload.unsupported", { count: state.unsupported }),
      state.tooMany > 0 && t("upload.tooMany", { count: state.tooMany }),
    ].filter(Boolean) as string[];
    const ok = !state.failed && !state.tooBig && !state.unsupported && !state.tooMany;
    return createPortal(
      <div className={`upload-toast ${ok ? "ok" : "warn"}`} role="status" onClick={onDismiss}>
        <span aria-hidden>{ok ? "✓" : "!"}</span>
        <div>
          {(lines.length ? lines : [t("upload.nothing")]).map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
        <button type="button" onClick={onDismiss}>
          {t("upload.close")}
        </button>
      </div>,
      document.body
    );
  }

  const percent =
    state.phase === "picking" || !state.total
      ? null
      : Math.round((state.done / state.total) * 100);

  return createPortal(
    <div className="upload-overlay" role="alertdialog" aria-live="polite">
      <div className="upload-overlay-box">
        <span className="upload-overlay-spinner" aria-hidden />
        <h3>
          {state.phase === "picking"
            ? t("upload.gettingPhotos")
            : t(state.phase === "preparing" ? "upload.preparing" : "upload.uploading", {
                done: state.done,
                total: state.total,
              })}
        </h3>
        <p>
          {state.phase === "picking" ? t("upload.gettingPhotosHint") : t("upload.keepOpen")}
        </p>
        {percent !== null && (
          <div className="upload-overlay-bar">
            <span style={{ width: `${percent}%` }} />
          </div>
        )}
        {state.phase === "picking" && (
          <button type="button" className="upload-overlay-cancel" onClick={onDismiss}>
            {t("upload.cancel")}
          </button>
        )}
      </div>
    </div>,
    document.body
  );
}
