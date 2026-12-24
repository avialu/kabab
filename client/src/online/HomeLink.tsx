import { IS_ONLINE } from "./access";

/** Online mode: link back to the home page (new game / my games) */
export function HomeLink({ language }: { language: string }) {
  if (!IS_ONLINE) return null;
  return (
    <p style={{ marginTop: 0, marginBottom: "1rem" }}>
      <a href="/" style={{ color: "inherit", opacity: 0.85, display: "inline-block", padding: "0.75rem 0" }}>
        {language === "he" ? "🏠 למסך הבית (משחק חדש)" : "🏠 Home (new game)"}
      </a>
    </p>
  );
}
