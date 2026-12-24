import { describe, it, expect } from "vitest";
import { ScoringEngine } from "../game/ScoringEngine";

// Client file. The path is a variable so the server build doesn't compile it, and a
// full URL because Vitest can't resolve a relative path that it only sees at run time.
const clientFile = new URL("../../../client/src/utils/roundScore.ts", import.meta.url).href;
const { explainRound } = await import(/* @vite-ignore */ clientFile);

describe("results screen explanation", () => {
  it("matches the points the server gave", () => {
    for (let run = 0; run < 2000; run++) {
      const n = 3 + (run % 6);
      const cards = Array.from({ length: n }, (_, i) => ({
        cardId: `c${i}`,
        playerId: `p${i}`,
      }));
      const votes = cards.slice(1).map((own) => {
        const options = cards.filter((c) => c !== own);
        const pick =
          run % 7 === 0 ? 0 : Math.floor(Math.random() * options.length);
        return { voterId: own.playerId, cardId: options[pick].cardId };
      });
      const server = ScoringEngine.aggregateScores(
        ScoringEngine.calculateScores("p0", "c0", cards, votes)
      );
      // The storyteller scores exactly when only some players guessed
      const { outcome } = explainRound("p0", cards, votes);
      expect(outcome === "some").toBe(server.get("p0") === 3);
    }
  });
});
