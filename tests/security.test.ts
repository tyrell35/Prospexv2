import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rateLimit } from '../src/lib/rate-limit.ts';
import { isCronAuthorized } from '../src/lib/cron-secret.ts';

describe('rateLimit', () => {
  it('allows requests under the limit and blocks afterwards', async () => {
    const limiter = rateLimit({ interval: 60_000, uniqueTokenPerInterval: 10 });
    assert.equal((await limiter.check(2, 'ip-1')).success, true);
    assert.equal((await limiter.check(2, 'ip-1')).success, true);
    assert.equal((await limiter.check(2, 'ip-1')).success, false);
    assert.equal((await limiter.check(2, 'ip-2')).success, true);
  });
});

describe('isCronAuthorized', () => {
  it('accepts only the configured Bearer secret', () => {
    const previous = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'test-cron-secret';
    try {
      const ok = new Request('https://example.com/api/scan-areas', {
        headers: { authorization: 'Bearer test-cron-secret' },
      });
      const spoofed = new Request('https://example.com/api/scan-areas', {
        headers: { 'x-vercel-cron': '1' },
      });
      const missing = new Request('https://example.com/api/scan-areas');
      assert.equal(isCronAuthorized(ok), true);
      assert.equal(isCronAuthorized(spoofed), false);
      assert.equal(isCronAuthorized(missing), false);
    } finally {
      if (previous === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = previous;
    }
  });
});
