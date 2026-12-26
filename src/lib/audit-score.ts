// Website audit scoring helpers. Failed crawls and PageSpeed lookups stay
// unmeasured (null) instead of being treated as a zero or a 65-point wipeout.

export interface AuditChecks {
  ssl_check?: boolean | null;
  mobile_score?: number | null;
  speed_score?: number | null;
  has_social_media?: boolean | null;
  has_click_to_call?: boolean | null;
  has_video?: boolean | null;
  has_chatbot?: boolean | null;
  has_booking?: boolean | null;
  has_meta_description?: boolean | null;
  has_h1?: boolean | null;
  has_analytics?: boolean | null;
  has_schema?: boolean | null;
}

const DEDUCTIONS: Record<string, number> = {
  ssl_check: 15,
  has_social_media: 8,
  has_click_to_call: 8,
  has_video: 5,
  has_chatbot: 5,
  has_booking: 10,
  has_meta_description: 8,
  has_h1: 5,
  has_analytics: 10,
  has_schema: 6,
};

export function pagespeedScoreFromPayload(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const score = (payload as { lighthouseResult?: { categories?: { performance?: { score?: unknown } } } })
    .lighthouseResult?.categories?.performance?.score;
  if (typeof score !== 'number' || Number.isNaN(score)) return null;
  return Math.round(score * 100);
}

/**
 * Score only the checks that were actually measured.
 * Returns null when nothing usable was measured (failed crawl + failed PageSpeed
 * and no SSL signal).
 */
export function calculateAuditScore(checks: AuditChecks): number | null {
  let measured = 0;
  let score = 100;

  for (const [key, deduction] of Object.entries(DEDUCTIONS)) {
    const value = checks[key as keyof AuditChecks];
    if (value === true || value === false) {
      measured += 1;
      if (value === false) score -= deduction;
    }
  }

  if (typeof checks.mobile_score === 'number') {
    measured += 1;
    if (checks.mobile_score < 50) score -= 10;
    else if (checks.mobile_score < 70) score -= 5;
  }
  if (typeof checks.speed_score === 'number') {
    measured += 1;
    if (checks.speed_score < 50) score -= 10;
    else if (checks.speed_score < 70) score -= 5;
  }

  if (measured === 0) return null;
  return Math.max(0, Math.min(100, score));
}

export function topWebsiteFlaws(checks: AuditChecks | null | undefined, limit = 2): string[] {
  if (!checks) return [];
  const flaws: Array<{ weight: number; label: string }> = [];
  if (checks.ssl_check === false) flaws.push({ weight: 15, label: 'No HTTPS / SSL' });
  if (typeof checks.mobile_score === 'number' && checks.mobile_score < 50) {
    flaws.push({ weight: 14, label: `Weak mobile PageSpeed (${checks.mobile_score}/100)` });
  }
  if (typeof checks.speed_score === 'number' && checks.speed_score < 50) {
    flaws.push({ weight: 13, label: `Slow desktop speed (${checks.speed_score}/100)` });
  }
  if (checks.has_booking === false) flaws.push({ weight: 12, label: 'No online booking' });
  if (checks.has_click_to_call === false) flaws.push({ weight: 11, label: 'No click-to-call' });
  if (checks.has_meta_description === false) flaws.push({ weight: 10, label: 'Missing meta description' });
  if (checks.has_h1 === false) flaws.push({ weight: 9, label: 'Missing H1 heading' });
  if (checks.has_analytics === false) flaws.push({ weight: 8, label: 'No analytics installed' });
  if (checks.has_schema === false) flaws.push({ weight: 7, label: 'No schema markup' });
  if (checks.has_social_media === false) flaws.push({ weight: 6, label: 'No social profile links' });
  if (checks.has_chatbot === false) flaws.push({ weight: 4, label: 'No website chat' });
  if (checks.has_video === false) flaws.push({ weight: 3, label: 'No video on site' });
  flaws.sort((a, b) => b.weight - a.weight);
  return flaws.slice(0, limit).map(f => f.label);
}

export function isWeakWebsite(auditScore: number | null | undefined, hasWebsite: boolean): boolean {
  if (!hasWebsite) return true;
  if (auditScore == null) return false;
  return auditScore < 60;
}
