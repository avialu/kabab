# Kabab

A multiplayer card game for phones, played with your own pictures. One player gives a clue about a card, the others try to blend in, and everyone votes.

Players join from a link or a QR code. There is nothing to install and no account to create.

**Play it: https://dixit.avia-lurie.workers.dev** (English and Hebrew). You need at least three players, each on their own phone. Add your own pictures, and the game fills in the rest from a shared deck. An open game closes after three hours, and only a few can run at once.

Built with TypeScript, React, Vite, Express, Socket.IO, Zod, Cloudflare Workers and Durable Objects, and Vitest. To see the screens without other players, run the [demo on your computer](#run-it).

| Give a clue | Find the card | See who voted for what | In Hebrew |
|---|---|---|---|
| <img src="docs/screenshots/storyteller.png" width="200" alt="The storyteller picks one of six cards and types a clue"> | <img src="docs/screenshots/voting.png" width="200" alt="Voting for the card that belongs to the storyteller"> | <img src="docs/screenshots/results.png" width="200" alt="Round results with each player's card, votes and points"> | <img src="docs/screenshots/voting-hebrew.png" width="200" alt="The voting screen in Hebrew, right to left"> |

## How a round works

1. The storyteller picks a card from their hand and gives a clue.
2. Everyone else picks the card in their own hand that fits the clue best.
3. The cards are shuffled and shown, and everyone but the storyteller votes for the storyteller's card.
4. If everyone or no one finds it, the storyteller gets nothing. A good clue is half a hint.

The full rules are in [docs/game-rules.md](docs/game-rules.md).

## What is interesting in the code

- **One set of game rules, two servers.** The logic in `server/src/game` runs in a Node server for a home network and in Cloudflare Durable Objects for online play. A small adapter speaks the same events over a plain WebSocket.
- **A room is a Durable Object.** Each game has its own memory, storage, images and invitation link. It is saved after changes, so it survives going to sleep, and it is deleted with its images when the host closes it.
- **Built for phones that disconnect.** Locked screens and network changes are normal, so the client detects dead connections, reconnects and resumes the same seat.
- **Duplicate pictures are caught by how they look.** Phones compress the same photo differently, so the deck compares visual fingerprints and not only bytes.
- **English and Hebrew.** Each player can use their own language in the same game, including right-to-left layout.

[docs/architecture.md](docs/architecture.md) explains how the parts fit together.

## Run it

You need Node.js 22.12 or later.

**On your home network:**

```bash
npm install
npm run build
npm start
```

The server prints an address that phones on the same Wi-Fi can open. If they can't connect, run `./diagnose-network.sh` (macOS).

**Online, on your own Cloudflare account:** it uses only features of the Workers Free plan. Follow [docs/deploy-cloudflare.md](docs/deploy-cloudflare.md).

**To look at the screens without other players:** run `npm run dev` and open `http://localhost:5174/demo`. The sample cards there load from picsum.photos.

A game needs at least three players and a deck of pictures. No pictures come with the code, so in your own copy you add them.

## Check

```bash
npm test                    # about two minutes, includes a full 20-player game
npm run build:cloudflare
npm run typecheck:worker
```

GitHub runs the same checks on every pull request and on every push to `main` (`.github/workflows/checks.yml`).

## Credits

The game is played in the style of the board game Dixit, designed by Jean-Louis Roubira and published by Libellud. This is an independent fan project. It is not affiliated with or endorsed by them, and it contains none of their artwork.

## License

The code is under the [MIT License](LICENSE).
