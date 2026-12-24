import { useState } from "react";
import { IS_ONLINE, access } from "./access";
import { WsSocket } from "./wsSocket";

/**
 * Online mode, room host only: close the game for good. Everyone is sent to
 * the home page and the room (with its images) is deleted. For a rematch use
 * "play again" instead.
 */
export function CloseRoomButton({ language }: { language: string }) {
  const [confirming, setConfirming] = useState(false);
  if (!IS_ONLINE || !access.isHost()) return null;
  const he = language === "he";
  const t = he
    ? {
        close: "🚪 סגור את החדר",
        confirm: "לסגור את החדר? כל השחקנים יוצאו, והמשחק והתמונות יימחקו.",
        yes: "כן, סגור",
        no: "ביטול",
      }
    : {
        close: "🚪 Close the room",
        confirm: "Close the room? Everyone leaves, and the game and its images are deleted.",
        yes: "Yes, close it",
        no: "Cancel",
      };

  if (!confirming) {
    return (
      <button type="button" className="btn btn-secondary" onClick={() => setConfirming(true)}>
        {t.close}
      </button>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
      <p style={{ fontWeight: 600, margin: 0 }}>{t.confirm}</p>
      <div style={{ display: "flex", gap: "0.5rem" }}>
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => WsSocket.current?.emit("adminCloseRoom")}
        >
          {t.yes}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setConfirming(false)}>
          {t.no}
        </button>
      </div>
    </div>
  );
}
