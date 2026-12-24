import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { GameManager } from "../game/GameManager.js";
import { attachGameHandlers, type GameIo, type GameSocket } from "../gameHandlers.js";

/** A player's connection: fire() is a message from the browser */
class FakeSocket implements GameSocket {
  data = {};
  sent: { event: string; data: any }[] = [];
  private handlers = new Map<string, (data?: any) => void>();
  constructor(readonly id: string) {}
  on(event: string, handler: (data?: any) => void) {
    this.handlers.set(event, handler);
  }
  emit(event: string, data?: unknown) {
    this.sent.push({ event, data });
  }
  disconnect() {}
  fire(event: string, data?: unknown) {
    this.handlers.get(event)?.(data);
  }
  last(event: string) {
    return this.sent.filter((m) => m.event === event).at(-1)?.data;
  }
}

const SECRET = (name: string) => `secret-of-${name}`.padEnd(20, "x");

describe("game handlers", () => {
  let game: GameManager;
  let handlers: ReturnType<typeof attachGameHandlers>;
  let connect: (id: string) => FakeSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    game = new GameManager();
    const sockets = new Map<string, FakeSocket>();
    let onConnection: (socket: FakeSocket) => void = () => {};
    const io: GameIo = {
      on: (_event, handler) => (onConnection = handler),
      emit: (event, data) => sockets.forEach((s) => s.emit(event, data)),
      to: (id) => ({ emit: (event, data) => sockets.get(id)?.emit(event, data) }),
      sockets: { sockets },
    };
    handlers = attachGameHandlers(io, game, () => "");
    connect = (id) => {
      const socket = new FakeSocket(id);
      sockets.set(id, socket);
      onConnection(socket);
      return socket;
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const join = (name: string) => {
    const socket = connect(`socket-${name}`);
    socket.fire("join", { name, clientId: name, secret: SECRET(name) });
    return socket;
  };
  const player = (name: string) => game.getRoomState().players.find((p) => p.id === name);

  it("keeps a player whose old connection closes after they are back", () => {
    join("host");
    const old = join("dana");
    connect("new").fire("reconnect", { clientId: "dana", secret: SECRET("dana") });
    old.fire("disconnect");
    expect(player("dana")?.isConnected).toBe(true);

    vi.advanceTimersByTime(31 * 60 * 1000);
    handlers.cleanupDisconnected(30 * 60 * 1000);
    expect(player("dana")).toBeDefined();
  });

  it("marks a player as disconnected when their last connection closes", () => {
    join("host");
    join("dana").fire("disconnect");
    expect(player("dana")?.isConnected).toBe(false);
  });

  it.each(["reconnect", "join", "joinSpectator"])(
    "doesn't give a player's seat to someone else through %s",
    (event) => {
      join("host");
      const thief = connect("thief");
      for (const secret of [undefined, SECRET("thief")]) {
        thief.fire(event, { name: "host", clientId: "host", secret });
        thief.fire("adminSetSoundEnabled", { enabled: false });
      }
      expect(thief.last("playerState")).toBeUndefined();
      expect(game.getRoomState().soundEnabled).toBe(true);
    }
  );

  it("drops a connection that registered an id before its player joined", () => {
    join("host");
    const thief = connect("thief");
    thief.fire("joinSpectator", { clientId: "dana", secret: SECRET("thief") });
    join("dana");
    thief.fire("changeName", { newName: "stolen" });
    expect(player("dana")?.name).toBe("dana");
  });

  it("lets a seat saved without a secret back in, and protects it from then on", () => {
    join("host");
    game.addPlayer("dana", "dana");
    const dana = connect("dana-1");
    dana.fire("reconnect", { clientId: "dana", secret: SECRET("dana") });
    expect(dana.last("reconnectSuccess")).toBeDefined();
    const thief = connect("thief");
    thief.fire("reconnect", { clientId: "dana", secret: SECRET("thief") });
    expect(thief.last("reconnectSuccess")).toBeUndefined();
  });

  it("never sends secrets, and hides card owners until the reveal", () => {
    const sockets = Object.fromEntries(["host", "dana", "noa"].map((n) => [n, join(n)]));
    for (let i = 0; i < 100; i++) game.uploadImage(`data:image/jpeg;base64,${i}`, "host");
    sockets.host.fire("startGame");
    const storyteller = game.getRoomState().storytellerId!;
    const others = Object.keys(sockets).filter((n) => n !== storyteller);
    const hand = (n: string) => game.getPlayerState(n)!.hand[0].id;
    sockets[storyteller].fire("storytellerSubmit", { cardId: hand(storyteller), clue: "clue" });
    others.forEach((n) => sockets[n].fire("playerSubmitCard", { cardId: hand(n) }));

    const voting = sockets.dana.last("roomState");
    expect(voting.phase).toBe("VOTING");
    expect(voting.revealedCards.map((c: any) => c.playerId)).toEqual(["", "", ""]);
    expect(voting.revealedCards.map((c: any) => c.position)).toEqual([0, 1, 2]);

    others.forEach((n) => sockets[n].fire("playerVote", { cardId: hand(storyteller) }));
    const reveal = sockets.dana.last("roomState");
    expect(reveal.phase).toBe("REVEAL");
    expect(reveal.revealedCards.map((c: any) => c.playerId).sort()).toEqual(["dana", "host", "noa"]);
    expect(JSON.stringify(Object.values(sockets).map((s) => s.sent))).not.toContain("secret-of-");
  });

  it("deletes more images than the rate limit allows messages", () => {
    const host = join("host");
    join("dana");
    for (let i = 0; i < 150; i++) game.uploadImage(`data:image/jpeg;base64,${i}`, "host");
    game.uploadImage("data:image/jpeg;base64,dana", "dana");
    host.fire("deleteMyImages");
    expect(host.last("roomState").deckImages.map((c: any) => c.uploadedBy)).toEqual(["dana"]);
  });
});
