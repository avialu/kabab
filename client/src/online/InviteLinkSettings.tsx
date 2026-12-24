import { useEffect, useState } from "react";
import { IS_ONLINE, access } from "./access";
import { WsSocket } from "./wsSocket";
import { CloseRoomButton } from "./CloseRoomButton";

/**
 * Online mode, host only: replace the invitation link.
 * The old link stops working and everyone who joined with it is sent to the
 * "private game" screen until they open the new link. Their seats are kept:
 * opening the new link on the same phone puts them back in the game.
 */
export function InviteLinkSettings({ language }: { language: string }) {
  const [status, setStatus] = useState<"idle" | "confirm" | "working" | "done" | "error">("idle");
  const he = language === "he";

  useEffect(() => {
    const socket = WsSocket.current;
    if (!socket) return;
    const onAck = (data: { success: boolean }) => setStatus(data?.success ? "done" : "error");
    socket.on("adminRotateJoinKeyAck", onAck);
    return () => {
      socket.off("adminRotateJoinKeyAck", onAck);
    };
  }, []);

  // Only the host (room creator or site owner) can do this
  if (!IS_ONLINE || !access.isHost()) return null;

  const t = he
    ? {
        title: "🔗 קישור הזמנה",
        desc: "אם הקישור הגיע למישהו שלא רצית, אפשר ליצור קישור חדש. הקישור הישן יפסיק לעבוד, ומי שנכנס דרכו יצטרך את הקישור החדש (המקום שלו במשחק נשמר).",
        button: "צור קישור הזמנה חדש",
        confirm: "בטוח? כל השחקנים חוץ ממך ינותקו עד שיפתחו את הקישור החדש.",
        yes: "כן, צור חדש",
        no: "ביטול",
        done: "נוצר קישור חדש. שתפו את קוד ה-QR או הקישור החדש מהמסך הראשי.",
        error: "לא הצלחנו ליצור קישור חדש. נסו שוב.",
      }
    : {
        title: "🔗 Invitation link",
        desc: "If the link reached someone it shouldn't have, create a new one. The old link stops working, and everyone who used it needs the new link (their place in the game is kept).",
        button: "Create new invitation link",
        confirm: "Sure? Everyone except you will be disconnected until they open the new link.",
        yes: "Yes, create new",
        no: "Cancel",
        done: "New link created. Share the new QR code or link from the main screen.",
        error: "Couldn't create a new link. Please try again.",
      };

  const rotate = () => {
    setStatus("working");
    WsSocket.current?.emit("adminRotateJoinKey");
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
      <p style={{ fontSize: "0.85rem", opacity: 0.8, marginBottom: "0.75rem" }}>{t.desc}</p>
      {status === "confirm" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
          <p style={{ fontWeight: 600 }}>{t.confirm}</p>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button type="button" className="btn btn-danger" onClick={rotate}>
              {t.yes}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setStatus("idle")}>
              {t.no}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-secondary"
          disabled={status === "working"}
          onClick={() => setStatus("confirm")}
        >
          {t.button}
        </button>
      )}
      {status === "done" && <p style={{ marginTop: "0.5rem" }}>✅ {t.done}</p>}
      {status === "error" && <p style={{ marginTop: "0.5rem", color: "#ff6b6b" }}>{t.error}</p>}
      <div style={{ marginTop: "1rem" }}>
        <CloseRoomButton language={language} />
      </div>
    </div>
  );
}
