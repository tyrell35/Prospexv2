// Facebook Page ID helpers. Pure URL parsing lives here so hunt enrich,
// ad-check, and unit tests share one implementation.

const FB_HOST_RE = /(?:^|\.)facebook\.com$|(?:^|\.)fb\.com$/i;

const RESERVED_SLUGS = new Set([
  'sharer', 'tr', 'pixel', 'plugins', 'dialog', 'photo', 'video', 'watch',
  'reel', 'reels', 'stories', 'groups', 'events', 'marketplace', 'login',
  'share', 'permalink.php', 'story.php', 'photo.php', 'watch.php',
  'pages', 'profile.php', 'pg',
]);

export function normalisePageName(name: string | null | undefined): string {
  return (name || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(ltd|limited|llc|inc|plc|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Safe page-name match for Meta Ad Library fallback search.
 * Unrelated keyword hits must not count as a verified page.
 */
export function pageNamesMatch(expected: string | null | undefined, actual: string | null | undefined): boolean {
  const a = normalisePageName(expected);
  const b = normalisePageName(actual);
  if (!a || !b) return false;
  if (a === b) return true;

  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  // Require a substantial overlap so "clinic" cannot match every clinic page.
  if (shorter.length < 8) return false;
  if (!longer.includes(shorter)) return false;
  // Reject matches that only share a generic suffix/prefix of the longer name.
  const extra = longer.replace(shorter, '').trim();
  if (!extra) return true;
  const extraTokens = extra.split(' ').filter(Boolean);
  const generic = new Set(['clinic', 'dental', 'dentist', 'spa', 'studio', 'london', 'uk', 'the']);
  return extraTokens.every(t => generic.has(t));
}

export function isFacebookUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url.startsWith('http') ? url : `https://${url}`);
    return FB_HOST_RE.test(u.hostname.replace(/^www\./, '').replace(/^m\./, ''));
  } catch {
    return /facebook\.com|fb\.com/i.test(url);
  }
}

/**
 * Pull a numeric Facebook Page ID out of a stored page URL when the URL
 * already contains one. Vanity URLs return null — callers may resolve those
 * separately.
 */
export function cleanFacebookUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const cleaned = url.trim().replace(/[)\].,;:!?]+$/g, '');
  return cleaned || null;
}

export function extractFbPageIdFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const raw = cleanFacebookUrl(url);
  if (!raw) return null;

  // Pixel and share URLs also carry id=, but those are not Page IDs.
  if (/facebook\.com\/(?:tr|sharer|plugins|dialog|pixel)\b/i.test(raw)) return null;

  const profile = raw.match(/profile\.php\?[^#]*\bid=(\d{6,})/i);
  if (profile) return profile[1];

  const pagesPath = raw.match(/facebook\.com\/pages\/(?:[^/?#]+\/)?(\d{6,})/i);
  if (pagesPath) return pagesPath[1];

  try {
    const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    if (!FB_HOST_RE.test(u.hostname.replace(/^www\./, '').replace(/^m\./, ''))) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] && /^\d{6,}$/.test(parts[0])) return parts[0];
    if (parts[0]?.toLowerCase() === 'pg' && parts[1] && /^\d{6,}$/.test(parts[1])) return parts[1];
  } catch {
    const numeric = raw.match(/facebook\.com\/(\d{6,})(?:[/?#]|$)/i);
    if (numeric) return numeric[1];
  }
  return null;
}

export function facebookSlugFromUrl(url: string | null | undefined): string | null {
  const raw = cleanFacebookUrl(url);
  if (!raw) return null;
  try {
    const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    if (!FB_HOST_RE.test(u.hostname.replace(/^www\./, '').replace(/^m\./, ''))) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length === 0) return null;
    let slug = parts[0];
    if (slug.toLowerCase() === 'pg' || slug.toLowerCase() === 'pages') {
      slug = parts[1] || '';
    }
    if (!slug || RESERVED_SLUGS.has(slug.toLowerCase()) || /^\d+$/.test(slug)) return null;
    return slug;
  } catch {
    return null;
  }
}

/**
 * Pick a clinic Facebook page from HTML. Pixel, share, and watch URLs are
 * ignored so a later vanity or profile.php link can still be used.
 */
export function pickFacebookPageFromHtml(html: string): { fb_page_url: string | null; fb_page_id: string | null } {
  let fb_page_url: string | null = null;
  const fbUrls = html.match(/(?:https?:\/\/)?(?:www\.|m\.)?facebook\.com\/[^\s"'<>]+/gi) || [];
  for (const matched of fbUrls) {
    const raw = cleanFacebookUrl(matched);
    if (!raw) continue;
    const numeric = extractFbPageIdFromUrl(raw);
    if (numeric) {
      return {
        fb_page_id: numeric,
        fb_page_url: raw.startsWith('http') ? raw : `https://${raw}`,
      };
    }
    const slug = facebookSlugFromUrl(raw);
    if (slug && !fb_page_url) {
      fb_page_url = `https://facebook.com/${slug}`;
    }
  }
  return { fb_page_url, fb_page_id: null };
}

export function extractPageIdFromHtml(html: string): string | null {
  const patterns = [
    /"pageID"\s*:\s*"(\d{6,})"/i,
    /"page_id"\s*:\s*"(\d{6,})"/i,
    /page_id["'\s:=]+(\d{6,})/i,
    /fb:\/\/page\/(\d{6,})/i,
    /content="fb:\/\/page\/?\?id=(\d{6,})"/i,
    /"entity_id"\s*:\s*"(\d{6,})"/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) return m[1];
  }
  return null;
}

function metaToken(): string | null {
  return (
    process.env.META_AD_LIBRARY_TOKEN ||
    process.env.META_ACCESS_TOKEN ||
    process.env.META_ADS_TOKEN ||
    null
  );
}

/**
 * Resolve a numeric Page ID from a stored Facebook URL.
 * Order: URL parse → Graph API slug lookup → public HTML scrape.
 * Only facebook.com / fb.com hosts are fetched.
 */
export async function resolveFacebookPageId(url: string | null | undefined): Promise<string | null> {
  const fromUrl = extractFbPageIdFromUrl(url);
  if (fromUrl) return fromUrl;
  if (!url || !isFacebookUrl(url)) return null;

  const slug = facebookSlugFromUrl(url);
  const token = metaToken();
  if (slug && token) {
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(slug)}?fields=id,name&access_token=${encodeURIComponent(token)}`,
        { signal: AbortSignal.timeout(8000) },
      );
      if (res.ok) {
        const data = await res.json().catch(() => null) as { id?: string } | null;
        if (data?.id && /^\d{6,}$/.test(data.id)) return data.id;
      }
    } catch {
      // Fall through to HTML scrape.
    }
  }

  try {
    const target = url.startsWith('http') ? url : `https://${url}`;
    const parsed = new URL(target);
    if (!FB_HOST_RE.test(parsed.hostname.replace(/^www\./, '').replace(/^m\./, ''))) return null;
    const res = await fetch(parsed.toString(), {
      signal: AbortSignal.timeout(8000),
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Prospex/1.0; +https://infinityclients.com)',
        Accept: 'text/html',
      },
    });
    if (!res.ok) return extractFbPageIdFromUrl(res.url);
    const redirected = extractFbPageIdFromUrl(res.url);
    if (redirected) return redirected;
    const html = await res.text();
    return extractPageIdFromHtml(html);
  } catch {
    return null;
  }
}
