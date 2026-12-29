/**
 * OpenGames: the shared budget for games created without a password.
 *
 * One Durable Object for the whole site. The Workers Free plan gives the whole
 * account about 28 hours a day of running games (13,000 GB-s at 128 MB), so open
 * games may use only part of it. Games created with a password are not counted.
 */
import { DurableObject } from "cloudflare:workers";

const HOUR_MS = 60 * 60 * 1000;

/** An open game is closed this long after it was created, even mid-game */
export const OPEN_GAME_MAX_MS = 3 * HOUR_MS;
/** How many open games may exist at the same time */
const MAX_OPEN_AT_ONCE = 3;
/** Total time open games may use in any 24 hours */
const DAILY_BUDGET_MS = 18 * HOUR_MS;
const DAY_MS = 24 * HOUR_MS;

export const OPEN_GAMES_NAME = "open-games";

export class OpenGames extends DurableObject {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.sql = ctx.storage.sql;
    // ended: the actual end, or until then the latest time the game can end
    this.sql.exec(`CREATE TABLE IF NOT EXISTS games (
      room TEXT PRIMARY KEY, started INTEGER NOT NULL, ended INTEGER NOT NULL)`);
  }

  /** Take a place for a new open game. False when all places or today's time are used. */
  async reserve(room: string): Promise<boolean> {
    const now = Date.now();
    this.sql.exec(`DELETE FROM games WHERE ended < ?`, now - DAY_MS);
    const { active, used } = this.sql
      .exec<{ active: number; used: number }>(
        `SELECT COALESCE(SUM(ended > ?), 0) AS active, COALESCE(SUM(ended - started), 0) AS used FROM games`,
        now
      )
      .one();
    if (active >= MAX_OPEN_AT_ONCE || used + OPEN_GAME_MAX_MS > DAILY_BUDGET_MS) return false;
    this.sql.exec(
      `INSERT OR REPLACE INTO games (room, started, ended) VALUES (?, ?, ?)`,
      room,
      now,
      now + OPEN_GAME_MAX_MS
    );
    return true;
  }

  /** The game was closed: free its place and give back the time it didn't use */
  async release(room: string): Promise<void> {
    const now = Date.now();
    this.sql.exec(`UPDATE games SET ended = ? WHERE room = ? AND ended > ?`, now, room, now);
  }
}
