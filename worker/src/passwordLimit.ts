/**
 * Slows down password guessing. Every request that carries a password counts
 * against its sender's IP address, right or wrong, before the password is checked.
 *
 * Uses the Workers Rate Limiting binding (see "ratelimits" in wrangler.jsonc).
 * It counts separately in each Cloudflare location and is approximate, so it
 * is a brake on guessing and not a replacement for long random passwords.
 */
export async function passwordAttemptAllowed(
  limiter: RateLimit,
  request: Request
): Promise<boolean> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const { success } = await limiter.limit({ key: ip });
  return success;
}
