import { useState } from "react";
import { access } from "./access";

/**
 * Online mode home page (/):
 *  - "New game": creates a separate room. Whoever creates a room is its host.
 *    One game per host: starting a new one closes the one you're hosting.
 *    Without a password the game is open to anyone and has limits. The creator
 *    password (typed once, remembered on this device) removes them.
 *  - "Your game": the last game this device created or joined, to go back to
 *    (and, for its host, to close it).
 * Every room is independent: its own link, players, images and settings.
 */
export function Home() {
  const he = navigator.language?.toLowerCase().startsWith("he");
  const [password, setPassword] = useState("");
  const [needPassword, setNeedPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [rooms, setRooms] = useState(access.listRooms);
  const params = new URL(window.location.href).searchParams;
  const missing = params.get("missing");
  const closed = params.get("closed");

  const t = he
    ? {
        title: "🎨 קבב",
        newGame: "➕ משחק חדש",
        newGameHint: "כל משחק נפרד: קישור, שחקנים ותמונות משלו.",
        openHint: "המשחק פתוח עד 3 שעות, ואז הוא נסגר והתמונות נמחקות.",
        havePassword: "יש לי סיסמת יוצר",
        noPlaces: "כל המקומות תפוסים כרגע. נסו שוב מאוחר יותר.",
        passwordLabel: "סיסמת יוצר",
        create: "צור משחק",
        wrongPassword: "הסיסמה לא נכונה.",
        tooMany: "יותר מדי ניסיונות. חכו דקה ונסו שוב.",
        failed: "לא הצלחנו ליצור משחק. נסו שוב.",
        yourGame: "המשחק שלך",
        joinHint: "כדי להצטרף למשחק של מישהו אחר, פתחו את קישור ההזמנה שלו.",
        open: "חזרה למשחק",
        closeGame: "סגור משחק",
        host: "אתה המארח",
        player: "אתה משתתף",
        missing: "המשחק הזה כבר לא קיים.",
        closedNote: "המשחק נסגר.",
        confirmReplace:
          "משחק חדש יסגור את המשחק שאתה מארח עכשיו (השחקנים ייצאו והתמונות יימחקו). להמשיך?",
        confirmClose: "לסגור את המשחק? השחקנים ייצאו, והמשחק והתמונות יימחקו.",
      }
    : {
        title: "🎨 Kabab",
        newGame: "➕ New game",
        newGameHint: "Every game is separate: its own link, players and images.",
        openHint: "The game stays open for up to 3 hours, then it closes and its images are deleted.",
        havePassword: "I have a creator password",
        noPlaces: "All places are taken right now. Please try again later.",
        passwordLabel: "Creator password",
        create: "Create game",
        wrongPassword: "Wrong password.",
        tooMany: "Too many attempts. Wait a minute and try again.",
        failed: "Couldn't create a game. Please try again.",
        yourGame: "Your game",
        joinHint: "To join someone else's game, open their invitation link.",
        open: "Back to the game",
        closeGame: "Close game",
        host: "You're the host",
        player: "You're playing",
        missing: "That game no longer exists.",
        closedNote: "The game was closed.",
        confirmReplace:
          "A new game closes the game you're hosting now (players leave, images are deleted). Continue?",
        confirmClose: "Close the game? Players leave, and the game and its images are deleted.",
      };

  const current = rooms[0];
  const hostsCurrent = !!current && access.isHost(current.id);

  // Shown when this device has no saved password
  const [hasPassword, setHasPassword] = useState(() => !!access.getCreatorPassword());

  const createGame = async (pw: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pw ? { password: pw } : {}),
      });
      if (res.status === 401) {
        access.setCreatorPassword(null);
        setHasPassword(false);
        setNeedPassword(true);
        setError(t.wrongPassword);
        return;
      }
      if (res.status === 429) {
        setError(t.tooMany);
        return;
      }
      if (res.status === 503) {
        setError(t.noPlaces);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const { roomId, hostToken } = (await res.json()) as { roomId: string; hostToken: string };
      if (pw) access.setCreatorPassword(pw);
      access.setHostToken(roomId, hostToken);
      access.rememberRoom(roomId);
      window.location.href = `/r/${roomId}`;
    } catch {
      setError(t.failed);
    } finally {
      setBusy(false);
    }
  };

  /** Close a game this device hosts (deletes it on the server) */
  const closeGame = async (roomId: string): Promise<void> => {
    try {
      await fetch(`/api/rooms/${roomId}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hostToken: access.getHostToken(roomId) ?? "",
          password: access.getHostPassword() ?? "",
        }),
      });
    } catch {
      // gone already, or offline: it is cleaned up automatically later
    }
    access.forgetRoom(roomId);
    setRooms(access.listRooms());
  };

  const onNewGame = async (pw: string | null) => {
    // One game per host: a new one closes the one you're hosting now
    if (current && hostsCurrent) {
      if (!window.confirm(t.confirmReplace)) return;
      setBusy(true);
      await closeGame(current.id);
      setBusy(false);
    }
    void createGame(pw);
  };

  const onCloseCurrent = async () => {
    if (!current || !window.confirm(t.confirmClose)) return;
    setBusy(true);
    await closeGame(current.id);
    setBusy(false);
  };

  const box: React.CSSProperties = {
    padding: "1rem",
    background: "rgba(255, 255, 255, 0.08)",
    borderRadius: 12,
    marginBottom: "1rem",
  };

  return (
    <div
      dir={he ? "rtl" : "ltr"}
      style={{ minHeight: "100vh", display: "flex", justifyContent: "center", padding: 24, boxSizing: "border-box" }}
    >
      <div style={{ maxWidth: 440, width: "100%" }}>
        <h1 style={{ textAlign: "center" }}>{t.title}</h1>

        {(missing || closed) && (
          <p role="alert" style={{ ...box, color: "#ffb4b4" }}>
            {closed ? t.closedNote : t.missing}
          </p>
        )}

        {current && (
          <div style={box}>
            <h2 style={{ marginTop: 0, fontSize: "1.1rem" }}>{t.yourGame}</h2>
            <p style={{ marginTop: 0, opacity: 0.8 }}>
              {current.id} ·{" "}
              {hostsCurrent ? t.host : t.player}
            </p>
            <div style={{ display: "flex", gap: 8 }}>
              <a
                className="btn btn-primary"
                href={`/r/${current.id}`}
                style={{ flex: 1, textAlign: "center", textDecoration: "none" }}
              >
                {t.open}
              </a>
              {hostsCurrent && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => void onCloseCurrent()}
                >
                  {t.closeGame}
                </button>
              )}
            </div>
          </div>
        )}

        <div style={box}>
          <button
            type="button"
            className="btn btn-primary"
            style={{ width: "100%", padding: "14px", fontSize: 18 }}
            disabled={busy}
            onClick={() => void onNewGame(access.getCreatorPassword())}
          >
            {t.newGame}
          </button>
          <p style={{ fontSize: "0.85rem", opacity: 0.75, marginBottom: 0 }}>{t.newGameHint}</p>
          {!hasPassword && (
            <p style={{ fontSize: "0.85rem", opacity: 0.75, marginBottom: 0 }}>{t.openHint}</p>
          )}
          {!hasPassword && !needPassword && (
            <button
              type="button"
              onClick={() => setNeedPassword(true)}
              style={{
                minHeight: 44,
                padding: 0,
                background: "none",
                border: "none",
                color: "inherit",
                font: "inherit",
                fontSize: "0.85rem",
                textDecoration: "underline",
                cursor: "pointer",
              }}
            >
              {t.havePassword}
            </button>
          )}
          {needPassword && (
            <form
              style={{ display: "flex", gap: 8, marginTop: 12 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (password.trim()) void onNewGame(password.trim());
              }}
            >
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t.passwordLabel}
                className="input"
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: "10px 12px",
                  fontSize: 16,
                  color: "#eee",
                  background: "#2a2a3e",
                  border: "2px solid #4a4a68",
                  borderRadius: 8,
                }}
              />
              <button
                type="submit"
                className="btn btn-secondary"
                style={{ flexShrink: 0, whiteSpace: "nowrap" }}
                disabled={busy}
              >
                {t.create}
              </button>
            </form>
          )}
          {error && (
            <p role="alert" style={{ color: "#ff6b6b", fontWeight: 600 }}>
              {error}
            </p>
          )}
        </div>

        {!current && <p style={{ opacity: 0.75, textAlign: "center" }}>{t.joinHint}</p>}
      </div>
    </div>
  );
}
