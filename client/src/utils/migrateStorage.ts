/**
 * The game used to be called something else, and browsers that played it then
 * keep their saved seat, language and passwords under the old key prefix.
 * Moves them to the current prefix, so nobody loses their place in a game.
 *
 * Runs on import. It must be imported before anything that reads localStorage.
 */
const OLD_PREFIX = "dixit-";
const NEW_PREFIX = "kabab-";

try {
  for (const oldKey of Object.keys(localStorage)) {
    if (!oldKey.startsWith(OLD_PREFIX)) continue;
    const newKey = NEW_PREFIX + oldKey.slice(OLD_PREFIX.length);
    const value = localStorage.getItem(oldKey);
    if (value !== null && localStorage.getItem(newKey) === null) {
      localStorage.setItem(newKey, value);
    }
    localStorage.removeItem(oldKey);
  }
} catch {
  // Storage is blocked (private mode etc.): nothing to move
}
export {};
