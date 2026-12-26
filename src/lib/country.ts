// Shared country helpers. Keep this file free of server-only imports so
// scoring, hunt routes, and unit tests can all use the same UK detection.

const UK_EXACT = new Set([
  'uk',
  'gb',
  'gbr',
  'united kingdom',
  'great britain',
  'england',
  'scotland',
  'wales',
  'northern ireland',
]);

const UK_FALSE_POSITIVES = [
  /\bnew england\b/,
  /\bnew south wales\b/,
];

const UK_WORD = /\b(united kingdom|great britain|northern ireland|england|scotland|wales)\b/;

/**
 * True when a stored country string refers to the United Kingdom.
 * Accepts ISO codes and home-nation names, case-insensitive.
 * Uses whole-word matching so "New England" and "New South Wales" stay out.
 */
export function isUKCountry(country: string | null | undefined): boolean {
  if (!country) return false;
  const c = country.toLowerCase().trim();
  if (!c) return false;
  if (UK_EXACT.has(c)) return true;
  if (UK_FALSE_POSITIVES.some(re => re.test(c))) return false;
  return UK_WORD.test(c);
}

const COUNTRY_TO_ISO: Record<string, string> = {
  'united kingdom': 'GB',
  uk: 'GB',
  gb: 'GB',
  gbr: 'GB',
  'great britain': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  'northern ireland': 'GB',
  'united states': 'US',
  usa: 'US',
  us: 'US',
  canada: 'CA',
  ca: 'CA',
  australia: 'AU',
  au: 'AU',
  ireland: 'IE',
  ie: 'IE',
  germany: 'DE',
  france: 'FR',
  spain: 'ES',
  italy: 'IT',
  netherlands: 'NL',
  'new zealand': 'NZ',
};

export function isoCountry(country: string | null | undefined): string | null {
  if (!country) return null;
  const key = country.toLowerCase().trim();
  if (COUNTRY_TO_ISO[key]) return COUNTRY_TO_ISO[key];
  if (isUKCountry(country)) return 'GB';
  if (/^[a-z]{2}$/.test(key)) return key.toUpperCase();
  return country;
}

/** ISO-2 code for Meta Ad Library. Unmapped names fall back to GB, never a raw label. */
export function metaCountryCode(country: string | null | undefined, fallback = 'GB'): string {
  const iso = isoCountry(country);
  if (iso && /^[A-Z]{2}$/.test(iso)) return iso;
  return fallback;
}
