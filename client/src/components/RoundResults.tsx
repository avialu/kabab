import type { RoomState } from "../hooks/useGameState";
import type { TranslateFunction } from "../i18n";
import { explainRound } from "../utils/roundScore";
import { CardImage } from "./CardImage";
import { usePlayOnce } from "./RoundCards";

/** What happened this round, and which card was the storyteller's */
export function RoundResults({
  roomState,
  t,
}: {
  roomState: RoomState;
  t: TranslateFunction;
}) {
  const { storytellerId, revealedCards, votes, players } = roomState;
  const { outcome, correct, voters } = explainRound(
    storytellerId,
    revealedCards,
    votes
  );
  const storyCard = revealedCards.find((c) => c.playerId === storytellerId);
  const name =
    players.find((p) => p.id === storytellerId)?.name ||
    t("common.storyteller");

  // Results come in steps the first time: the card, then the votes, then points
  const staged = usePlayOnce(`reveal-${roomState.currentRound}`);

  return (
    <>
      <section
        className={`round-outcome outcome-${outcome} ${staged ? "staged" : ""}`}
      >
        {storyCard && (
          <div className="round-outcome-card">
            <CardImage
              src={storyCard.imageData}
              alt={t("reveal.playerCard", { name })}
            />
          </div>
        )}
        <div>
          <h3>{t("reveal.playerCard", { name })}</h3>
          <p>{t(`results.${outcome}`, { name, correct, voters })}</p>
        </div>
      </section>

      <h3 className="round-results-title">{t("results.whoVoted")}</h3>
    </>
  );
}
