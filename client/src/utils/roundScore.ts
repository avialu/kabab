/** How the guessing went this round (same rule as server ScoringEngine.ts) */
export function explainRound(
  storytellerId: string | null,
  cards: { cardId: string; playerId: string }[],
  votes: { voterId: string; cardId: string }[]
): { outcome: "some" | "all" | "none"; correct: number; voters: number } {
  const storyCard = cards.find((c) => c.playerId === storytellerId)?.cardId;
  const voters = cards.filter((c) => c.playerId !== storytellerId).length;
  const correct = votes.filter((v) => v.cardId === storyCard).length;
  const outcome =
    correct === 0 ? "none" : correct === voters ? "all" : "some";
  return { outcome, correct, voters };
}
