/**
 * In-memory rate limiter for API routes.
 * Tracks requests per token (usually IP or user id) with a fixed window.
 *
 * Serverless note: this Map lives in one isolate, so limits are best-effort
 * across Vercel instances. It still caps accidental bursts and naive abuse.
 */

interface RateLimitOptions {
  interval: number;
  uniqueTokenPerInterval: number;
}

interface TokenBucket {
  count: number;
  expiresAt: number;
}

export function rateLimit(options: RateLimitOptions) {
  const tokenCache = new Map<string, TokenBucket>();

  const cleanup = () => {
    const now = Date.now();
    for (const [key, bucket] of tokenCache) {
      if (bucket.expiresAt < now) tokenCache.delete(key);
    }
  };

  return {
    check: async (limit: number, token: string): Promise<{ success: boolean; remaining: number }> => {
      const now = Date.now();

      if (tokenCache.size > options.uniqueTokenPerInterval) cleanup();

      const bucket = tokenCache.get(token);

      if (!bucket || bucket.expiresAt < now) {
        tokenCache.set(token, { count: 1, expiresAt: now + options.interval });
        return { success: true, remaining: limit - 1 };
      }

      if (bucket.count >= limit) {
        return { success: false, remaining: 0 };
      }

      bucket.count += 1;
      return { success: true, remaining: limit - bucket.count };
    },
  };
}

const defaultLimiter = rateLimit({ interval: 60_000, uniqueTokenPerInterval: 500 });

export function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() || 'unknown';
  return request.headers.get('x-real-ip') || 'unknown';
}

export async function enforceRateLimit(
  request: Request,
  limit: number,
  token?: string,
): Promise<{ success: boolean; remaining: number }> {
  const path = new URL(request.url).pathname;
  return defaultLimiter.check(limit, token || `${path}:${clientIp(request)}`);
}
