import { describe, it, expect, beforeEach } from "vitest";
import { GameManager } from "../game/GameManager.js";
import { GamePhase } from "../game/types.js";

/**
 * Removing a player (kick, leave, long disconnect) in the middle of a round
 * must never leave the round waiting for that player.
 */
const mockImage = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAg";

function hand(gm: GameManager, id: string) {
  return gm.getPlayerState(id)!.hand;
}

describe("Removing a player mid-round", () => {
  let gm: GameManager;

  beforeEach(() => {
    gm = new GameManager();
    // Admin is the first storyteller; turn order: admin, p1, p2, p3
    gm.addPlayer("Admin", "admin");
    gm.addPlayer("P1", "p1");
    gm.addPlayer("P2", "p2");
    gm.addPlayer("P3", "p3");
    for (let i = 0; i < 200; i++) gm.uploadImage(mockImage, "admin");
    gm.startGame("admin");
    expect(gm.getRoomState().storytellerId).toBe("admin");
  });

  const tell = () => gm.storytellerSubmitCard("admin", hand(gm, "admin")[0].id, "clue");
  const choose = (id: string) => gm.playerSubmitCard(id, hand(gm, id)[0].id);

  it("kicking the only player who hasn't chosen moves on to voting", () => {
    tell();
    choose("p1");
    choose("p2");
    expect(gm.getCurrentPhase()).toBe(GamePhase.PLAYERS_CHOICE);

    gm.kickPlayer("admin", "p3");

    expect(gm.getCurrentPhase()).toBe(GamePhase.VOTING);
    expect(gm.getRoomState().revealedCards).toHaveLength(3);
  });

  it("a removed player's chosen card leaves the table", () => {
    tell();
    choose("p3");
    gm.kickPlayer("admin", "p3");
    choose("p1");
    choose("p2");

    expect(gm.getCurrentPhase()).toBe(GamePhase.VOTING);
    const owners = gm.getRoomState().revealedCards.map((c) => c.playerId);
    expect(owners).not.toContain("p3");
    expect(owners).toHaveLength(3);
  });

  it("kicking the only player who hasn't voted moves on to the results", () => {
    tell();
    choose("p1");
    choose("p2");
    choose("p3");
    const cards = gm.getRoomState().revealedCards;
    const vote = (id: string) =>
      gm.playerVote(id, cards.find((c) => c.playerId !== id)!.cardId);
    vote("p1");
    vote("p2");
    expect(gm.getCurrentPhase()).toBe(GamePhase.VOTING);

    gm.kickPlayer("admin", "p3");

    expect(gm.getCurrentPhase()).toBe(GamePhase.REVEAL);
  });

  it("a player leaving by themselves is handled the same way", () => {
    tell();
    choose("p1");
    choose("p2");
    gm.leavePlayer("p3");
    expect(gm.getCurrentPhase()).toBe(GamePhase.VOTING);
  });

  it("removing the storyteller mid-round skips to the next storyteller", () => {
    tell();
    choose("p1");
    gm.promoteToAdmin("admin", "p1");
    gm.kickPlayer("p1", "admin");

    const rs = gm.getRoomState();
    expect(rs.phase).toBe(GamePhase.STORYTELLER_CHOICE);
    expect(rs.storytellerId).toBe("p1");
    expect(rs.revealedCards).toHaveLength(0);
    expect(rs.currentClue).toBeNull();
    // Everyone still has a full hand (chosen cards were never taken away)
    expect(hand(gm, "p1")).toHaveLength(6);
  });

  it("removing the storyteller during the results keeps the turn order", () => {
    tell();
    choose("p1");
    choose("p2");
    choose("p3");
    const cards = gm.getRoomState().revealedCards;
    for (const id of ["p1", "p2", "p3"]) {
      gm.playerVote(id, cards.find((c) => c.playerId !== id)!.cardId);
    }
    expect(gm.getCurrentPhase()).toBe(GamePhase.REVEAL);

    gm.promoteToAdmin("admin", "p2");
    gm.kickPlayer("p2", "admin");
    gm.advanceToNextRound("p2");

    // The player after the removed storyteller tells the next story
    expect(gm.getRoomState().storytellerId).toBe("p1");
    expect(gm.getCurrentPhase()).toBe(GamePhase.STORYTELLER_CHOICE);
  });
});
