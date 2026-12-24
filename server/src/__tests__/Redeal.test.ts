import { describe, it, expect } from "vitest";
import { GameManager } from "../game/GameManager";
import { GamePhase } from "../game/types";

const IDS = ["p1", "p2", "p3"];

function startGame(images: number) {
  const gm = new GameManager();
  IDS.forEach((id) => gm.addPlayer(id, id));
  gm.setWinTarget(10, "p1");
  for (let i = 0; i < images; i++) {
    gm.uploadImage(`data:image/png;base64,${i}`, "p1");
  }
  gm.startGame("p1");
  return gm;
}

const hand = (gm: GameManager, id: string) =>
  gm.getPlayerState(id)!.hand.map((c) => c.id);

/** Plays a round up to REVEAL and returns the ids of the played cards */
function playRound(gm: GameManager): string[] {
  const teller = gm.getRoomState().storytellerId!;
  const others = IDS.filter((id) => id !== teller);
  const played = [teller, ...others].map((id) => hand(gm, id)[0]);
  gm.storytellerSubmitCard(teller, played[0], "clue");
  others.forEach((id, i) => gm.playerSubmitCard(id, played[i + 1]));
  // One right, one wrong, so nobody reaches the target quickly
  gm.playerVote(others[0], played[0]);
  gm.playerVote(others[1], played[1]);
  return played;
}

describe("new hands every round", () => {
  it("reshuffles all unplayed cards and deals 6 unique cards to everyone", () => {
    const gm = startGame(50);
    const before = IDS.map((id) => hand(gm, id));
    const played = playRound(gm);
    gm.advanceToNextRound("p1");

    const after = IDS.map((id) => hand(gm, id));
    after.forEach((h) => expect(h).toHaveLength(6));
    expect(new Set(after.flat()).size).toBe(18);
    played.forEach((id) => expect(after.flat()).not.toContain(id));
    expect(after).not.toEqual(before);
    // 50 cards - 3 played - 18 in hands
    expect(gm.getRoomState().deckSize).toBe(29);
  });

  it("ends the game when there aren't enough cards for full hands", () => {
    const gm = startGame(50);
    let rounds = 0;
    while (gm.getRoomState().phase !== GamePhase.GAME_END && rounds < 30) {
      playRound(gm);
      gm.advanceToNextRound("p1");
      rounds++;
      if (gm.getRoomState().phase !== GamePhase.GAME_END) {
        IDS.forEach((id) => expect(hand(gm, id)).toHaveLength(6));
      }
    }
    expect(gm.getRoomState().phase).toBe(GamePhase.GAME_END);
  });
});
