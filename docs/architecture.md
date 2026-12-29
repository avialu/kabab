# Architecture

## The parts

| Folder | What it does |
|---|---|
| `server/src/game/` | The game itself: phases, deck, scoring, duplicate detection. Knows nothing about networks. |
| `server/src/gameHandlers.ts` | Turns messages from players into calls to the game, and sends the results back. Shared by both servers. |
| `server/src/` (the rest) | The home-network server: Express and Socket.IO. Everything is in memory. |
| `worker/src/` | The online server on Cloudflare. |
| `client/src/` | The React client, used by both. `client/src/online/` holds the online-only parts. |

## One client, two transports

`VITE_TRANSPORT=ws` builds the client for Cloudflare. It then uses `client/src/online/wsSocket.ts`, which offers the few Socket.IO functions the app needs over a plain WebSocket. Without that setting, the client uses Socket.IO. The rest of the client doesn't know which one is in use.

On the server side, `worker/src/wsIo.ts` plays the same role, so `gameHandlers.ts` runs unchanged in both places.

## Online

- `GameRoom` is a Durable Object, one for each game. It holds the game in memory, saves it to its own SQLite storage after changes, and stores the uploaded images.
- `BaseDeck` is a single Durable Object with a permanent set of images. It fills a deck that is too small when a game starts.
- `OpenGames` is a single Durable Object that limits how many games are created without a password, and for how long.
- `index.ts` routes requests to the right room and creates new ones.
- `passwordLimit.ts` limits password attempts for each IP address.

[deploy-cloudflare.md](deploy-cloudflare.md) covers rooms, access and setup.

## The client

One page, `UnifiedGamePage`, covers joining, the lobby and the game. The board stays in the background, and each phase opens its own panel over it. The server owns the state: the client shows what it receives and sends the player's choices.

The board always ends above the floating buttons: the page measures them and passes their height to the CSS. Players on the same square are placed side by side and shrink to fit it. On phones, a panel's title keeps clear of the close button and the timer.

Texts are in `client/src/i18n/`, with one file for each language and a shared type, so a missing text fails the build.
