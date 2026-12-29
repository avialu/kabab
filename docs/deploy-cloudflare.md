# Online play on Cloudflare (free)

The game can run in two ways:

| Mode | How players connect | Commands |
|------|--------------------|----------|
| Local / LAN | Same Wi-Fi as the computer running the server | `npm run dev`, `npm start` |
| Online (Cloudflare) | From anywhere, with an invitation link | deployed by Cloudflare from `main` |

## How the online version works

- **Static client** (React, built by Vite into `server/public/`) is served by Workers Assets.
- **The game server** runs in a Durable Object for each game (`worker/src/GameRoom.ts`) instead of the
  Node/Express/Socket.IO server. It reuses the same game logic (`server/src/game/`) and the
  same event handlers (`server/src/gameHandlers.ts`). Browsers talk to it over a plain
  WebSocket at `/ws` (client side: `client/src/online/wsSocket.ts`).
- **Images** are stored in the Durable Object's own SQLite storage and served at `/img/<id>`.
  The game state only carries these short references. Unused images are cleaned up automatically.
- **The game is saved** after every change, so it survives the Durable Object going to sleep
  (for example when all phones are locked for a while).

## Base deck

A permanent set of images (`worker/src/BaseDeck.ts`, its own Durable Object, shared by all
games). When the host presses Start and the players uploaded fewer images than needed, the
game adds random base-deck images to make up exactly the difference, skipping pictures that
are already in the deck, and shows everyone a note. The lobby shows how many will be added.

The host (device logged in with the host password) manages it in the lobby settings:
upload many images at once (on a computer, select a whole folder), save the current deck
into it, view and delete images. Identical images are stored once.

## Games (rooms)

Every game is a separate room with its own Durable Object: its own invitation link,
players, images and saved state. Rooms don't affect each other.

- **Home page (`/`)**: "New game" creates a room and opens it. No password is needed. One game per host: a new game closes the one you're hosting.
  "Your game" goes back to the last game this device created or joined.
- **A room** lives at `/r/<room>`; the invitation link is `/r/<room>?k=<key>` (QR code in the game).
- **When the game is over** the host either plays again (rematch, same room) or presses
  **Close the room** (end-of-game screen, lobby menu, or home page): everyone is sent home and
  the room is deleted with its images.
- Rooms left open with nobody connected for **24 hours** are deleted automatically.
  Open games (see below) are deleted sooner.
  There is no permanent game: a game exists only between "New game" and closing it.

## Who can get in

- **Players** need the room's invitation link. Without it they only see a "this game is private" screen.
- **Room host**: whoever created the room (the browser keeps a host token). Only the host can be
  the game admin and replace the invitation link.
- **Creator password** (`CREATOR_PASSWORD` secret): lets friends create rooms without the limits of
  an open game. It is typed once per device.
- **Open games** are created without a password, by anyone. Free plan limits are shared by the
  whole account, so they are kept small: 3 at once, 18 hours in total in any 24, and each closes
  after 3 hours, or after 1 hour with nobody connected. Each can store 100 MB of images and take
  500 uploads. They use the base deck too, so put only pictures there that anyone may see. The limits are at the top of `worker/src/OpenGames.ts`
  and `worker/src/GameRoom.ts`.
- **Owner password** (`HOST_PASSWORD` secret): host in every room, can also create rooms, and is the
  only one who can manage the base deck.
- **A player's seat** belongs to the browser that joined with it. Player ids are visible to everyone in
  the room, so the browser also keeps a secret that the server checks when it reconnects.
- **Whose card is whose** is sent to the phones only at the reveal, not during the vote.
- Credentials are sent in the first WebSocket message, never in URLs.
- **Password attempts** are limited to about 10 a minute for each IP address, right or wrong
  (`worker/src/passwordLimit.ts`). The limit is approximate, so still use long random passwords.

## Cloudflare setup (once)

1. Workers & Pages → Create → Continue with GitHub → choose your copy of this repo.
2. Project name: choose one, and set the same `name` in `wrangler.jsonc`. It becomes part of the
   address. Changing it later creates a new Worker without the games, base deck and secrets.
3. Build command: `npm run build:cloudflare` · Deploy command: `npx wrangler deploy`.
4. After the first deploy: Worker → Settings → Variables and Secrets → Add →
   type **Secret**, name `HOST_PASSWORD`, value = your owner password → Deploy.
5. Same place, another **Secret**: `CREATOR_PASSWORD` = the password you give friends who may
   create games without limits → Deploy.

Cloudflare deploys every push to `main` and doesn't wait for the GitHub checks, so merge a pull
request only after its checks pass.

Everything used (Workers, Workers Assets, SQLite Durable Objects) is on the Workers Free plan.

## Local testing of the online version

```bash
printf "HOST_PASSWORD=owner-pw\nCREATOR_PASSWORD=creator-pw\n" > .dev.vars   # git-ignored
npm run dev:cloudflare                           # builds the client and runs wrangler dev
```
