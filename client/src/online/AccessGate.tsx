import { useState } from "react";
import { access } from "./access";

/**
 * Shown in online mode when this browser has no way into this game: no
 * invitation key, not its creator, no owner password. Players get in by opening
 * the invitation link (or scanning the QR code) the host shares; the site owner
 * can type the owner password once.
 */
export function AccessGate() {
  const isHebrew = navigator.language?.toLowerCase().startsWith("he");
  const [password, setPassword] = useState("");
  const authError = access.getAuthError();

  const t = isHebrew
    ? {
        title: "המשחק פרטי",
        body: "כדי להצטרף, פתחו את קישור ההזמנה או סרקו את קוד ה-QR שהמארח שיתף.",
        hostTitle: "אני בעל האתר",
        placeholder: "סיסמת בעל האתר",
        home: "← למסך המשחקים",
        submit: "כניסה",
        unauthorized: "הקישור או הסיסמה לא תקינים. בקשו מהמארח קישור חדש.",
        notConfigured: "השרת עוד לא הוגדר (חסרה סיסמת מארח בהגדרות של Cloudflare).",
      }
    : {
        title: "This game is private",
        body: "To join, open the invitation link or scan the QR code the host shared.",
        hostTitle: "I own this site",
        placeholder: "Owner password",
        home: "← Back to games",
        submit: "Enter",
        unauthorized: "That link or password isn't valid. Ask the host for a new link.",
        notConfigured: "The server isn't set up yet (the host password is missing in Cloudflare settings).",
      };

  const errorText =
    authError === "unauthorized"
      ? t.unauthorized
      : authError === "not_configured"
        ? t.notConfigured
        : null;

  return (
    <div
      dir={isHebrew ? "rtl" : "ltr"}
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        boxSizing: "border-box",
      }}
    >
      <div
        className="join-box"
        style={{ maxWidth: 420, width: "100%", textAlign: "center" }}
      >
        <h1 style={{ marginTop: 0 }}>🎨 {t.title}</h1>
        <p>{t.body}</p>
        {errorText && (
          <p role="alert" style={{ color: "#ff6b6b", fontWeight: 600 }}>
            {errorText}
          </p>
        )}
        <hr style={{ margin: "24px 0", opacity: 0.3 }} />
        <h2 style={{ fontSize: "1.1rem" }}>{t.hostTitle}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const p = password.trim();
            if (!p) return;
            access.setHostPassword(p);
            window.location.reload();
          }}
          style={{ display: "flex", gap: 8 }}
        >
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t.placeholder}
            className="input"
            style={{ flex: 1, padding: "10px 12px", fontSize: 16 }}
          />
          <button type="submit" className="btn btn-primary" style={{ padding: "10px 16px" }}>
            {t.submit}
          </button>
        </form>
        <p style={{ marginTop: 24 }}>
          <a href="/" style={{ color: "inherit", opacity: 0.8 }}>
            {t.home}
          </a>
        </p>
      </div>
    </div>
  );
}
