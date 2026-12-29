# Kabab: instructions for coding agents

A multiplayer card game for phones. Start with `README.md` and `docs/architecture.md`.

## Where things live
- `server/src/game/`, `server/src/gameHandlers.ts`: game logic, shared by the home-network and online versions.
- `worker/src/`: the online server (Durable Objects `GameRoom`, `BaseDeck`, `OpenGames`).
- `client/src/`: React client. Texts in `client/src/i18n/`: update `he.ts` and `en.ts` together.

## Check
- `npm test` (about two minutes), `npm run build:cloudflare` and `npm run typecheck:worker`.
- GitHub runs these on every pull request (`.github/workflows/checks.yml`). Merge only when they pass: Cloudflare deploys `main` without waiting for them.
- UI change: look at it at phone size, in Hebrew (right to left) and English.

## Deploy
- Every push to `main` goes live through Cloudflare Workers Builds, possibly in the middle of someone's game.
- The live Worker is still named `dixit`. Don't rename it in `wrangler.jsonc`: a new name creates an empty Worker without the games, base deck and secrets.

## Rules
- Use only features of the Workers Free plan.
- No passwords or keys in code, commits or logs. They are Cloudflare secrets.
- Players' images are private. Never commit them.
- Work on a branch with a pull request, and update the docs in the same one.

## Product decisions
- A game exists only from when someone creates it until it is closed. One game per host, rematch in the same room.
- Joining needs the room's invitation link. Anyone can create an open game, within limits that protect the free plan (`worker/src/OpenGames.ts`). Never loosen them without the owner.
- Open games use the base deck too, so anyone can see its pictures (the owner's choice). Only the owner password can change it. The creator password gives a game without the limits.
- The base deck fills in missing images at game start, with a note to the players.
