import { NextResponse, type NextRequest } from 'next/server';
import { isCronAuthorized } from '@/lib/cron-secret';

export { isCronAuthorized };

/**
 * Fail-closed cron gate. Vercel Cron sends `Authorization: Bearer ${CRON_SECRET}`
 * when that env var is set. The `x-vercel-cron` header is not treated as proof
 * of origin because any client can spoof it.
 */
export function cronOrUnauthorized(request: NextRequest | Request): NextResponse | null {
  if (isCronAuthorized(request)) return null;
  if (!process.env.CRON_SECRET) {
    return NextResponse.json(
      { error: 'CRON_SECRET is not configured' },
      { status: 500 },
    );
  }
  return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
}

/** Headers for server-to-server calls that should pass the cron/internal gate. */
export function internalAuthHeaders(): Record<string, string> {
  const secret = process.env.CRON_SECRET;
  return secret ? { authorization: `Bearer ${secret}` } : {};
}
