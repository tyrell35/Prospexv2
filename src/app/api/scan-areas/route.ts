import { NextRequest, NextResponse } from 'next/server';

import { supabaseAdmin as supabase } from "@/lib/supabase-admin";
import { cronOrUnauthorized, isCronAuthorized } from '@/lib/cron-auth';
import { authOr401 } from '@/lib/api-auth';
import {
  clampScanCount,
  redactSecrets,
  scanRunStatus,
  searchAreaWithPlaces,
  shouldMarkAreaScanned,
} from '@/lib/places-search';

function getKey(envKey: string): string {
  return process.env[envKey] || '';
}

// ─── SAFE ARRAY — matches the working scraper's parser ─────
function safeArray(data: unknown): Record<string, unknown>[] {
  if (!data) return [];
  if (Array.isArray(data)) {
    if (data.length > 0 && Array.isArray(data[0])) {
      return (data[0] as unknown[]).filter(
        (item): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item)
      );
    }
    return data.filter(
      (item): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item)
    );
  }
  if (typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (Array.isArray(obj.data)) return safeArray(obj.data);
    if (Array.isArray(obj.results)) return safeArray(obj.results);
  }
  return [];
}

type SearchProvider = 'google_places' | 'outscraper' | 'apify';

class AreaSearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AreaSearchError';
  }
}

class PartialAreaSearchError extends AreaSearchError {
  readonly items: Record<string, unknown>[];
  readonly provider: SearchProvider;

  constructor(message: string, items: Record<string, unknown>[], provider: SearchProvider) {
    super(message);
    this.name = 'PartialAreaSearchError';
    this.items = items;
    this.provider = provider;
  }
}

// ─── BUSINESS SEARCH (Google Places primary, optional legacy fallback) ──────
async function searchAreaBusinesses(
  searchTerms: string[],
  lat: number | null,
  lng: number | null,
  country: string | null,
): Promise<{ items: Record<string, unknown>[]; provider: SearchProvider }> {
  const placesKey = getKey('GOOGLE_PLACES_API_KEY');
  const errors: string[] = [];

  if (placesKey) {
    try {
      const { items } = await searchAreaWithPlaces({
        searchTerms,
        apiKey: placesKey,
        lat,
        lng,
        country,
        isExistingLead: async (businessName) => {
          const { data: existing } = await supabase
            .from('leads')
            .select('id')
            .ilike('business_name', businessName)
            .limit(1)
            .maybeSingle();
          return !!existing;
        },
      });
      return { items: items as unknown as Record<string, unknown>[], provider: 'google_places' };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      errors.push(`Google Places: ${msg}`);
      console.error(`[scan-areas] Google Places search failed: ${msg}`);
    }
  } else {
    errors.push('Google Places: GOOGLE_PLACES_API_KEY is not configured');
    console.error('[scan-areas] GOOGLE_PLACES_API_KEY is not configured');
  }

  // Optional fallback only. Area scans do not require Outscraper or Apify.
  const partialItems: Record<string, unknown>[] = [];
  let partialProvider: SearchProvider | null = null;

  const outscrapeKey = getKey('OUTSCRAPER_API_KEY');
  if (outscrapeKey) {
    try {
      const items = await collectFallbackTerms(searchTerms, 'outscraper', (term) =>
        outscrapeSearchDirect(term, outscrapeKey, lat, lng),
      );
      console.warn('[scan-areas] Using Outscraper fallback after Places failure');
      return { items, provider: 'outscraper' };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      errors.push(`Outscraper: ${msg}`);
      console.error(`[scan-areas] Outscraper fallback failed: ${msg}`);
      if (err instanceof PartialAreaSearchError) {
        partialItems.push(...err.items);
        partialProvider = 'outscraper';
      }
    }
  }

  const apifyKey = getKey('APIFY_API_TOKEN');
  if (apifyKey) {
    try {
      const items = await collectFallbackTerms(searchTerms, 'apify', (term) =>
        apifySearchDirect(term, apifyKey, lat, lng),
      );
      console.warn('[scan-areas] Using Apify fallback after Places failure');
      return { items: [...partialItems, ...items], provider: 'apify' };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      errors.push(`Apify: ${msg}`);
      console.error(`[scan-areas] Apify fallback failed: ${msg}`);
      if (err instanceof PartialAreaSearchError) {
        partialItems.push(...err.items);
        partialProvider = partialProvider || 'apify';
      }
    }
  }

  if (partialItems.length > 0 && partialProvider) {
    throw new PartialAreaSearchError(
      errors.join(' | ') || 'Fallback search was incomplete',
      partialItems,
      partialProvider,
    );
  }

  throw new AreaSearchError(errors.join(' | ') || 'No business-search provider available');
}

async function collectFallbackTerms(
  searchTerms: string[],
  provider: SearchProvider,
  searchTerm: (term: string) => Promise<Record<string, unknown>[]>,
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  const termErrors: string[] = [];
  let succeededTerms = 0;

  for (const term of searchTerms) {
    try {
      const batch = await searchTerm(term);
      items.push(...batch);
      succeededTerms += 1;
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      termErrors.push(msg);
    }
  }

  if (termErrors.length === 0) return items;
  if (succeededTerms > 0) {
    throw new PartialAreaSearchError(termErrors.join(' | '), items, provider);
  }
  throw new AreaSearchError(termErrors.join(' | ') || 'Fallback search failed');
}

// ─── OUTSCRAPER DIRECT (optional fallback) ──────────────────
async function outscrapeSearchDirect(query: string, key: string, lat?: number | null, lng?: number | null): Promise<Record<string, unknown>[]> {
  const params = new URLSearchParams({
    query, limit: '50', language: 'en', async: 'false',
    dropDuplicates: 'true', extractContacts: 'true', enrichment: 'emails_and_contacts',
  });
  if (lat && lng) params.set('coordinates', `@${lat},${lng},14z`);

  console.log(`[scan-areas] Outscraper query: "${query}" coords: ${lat},${lng}`);

  const res = await fetch(`https://api.app.outscraper.com/maps/search-v3?${params}`, {
    headers: { 'X-API-KEY': key },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Outscraper error (${res.status}): ${redactSecrets(errText).slice(0, 300)}`);
  }

  const rawData = await res.json();
  const items = safeArray(rawData);
  console.log(`[scan-areas] Outscraper returned ${items.length} raw items for "${query}"`);
  return items;
}

// ─── APIFY DIRECT (optional fallback) ───────────────────────
async function apifySearchDirect(query: string, key: string, lat?: number | null, lng?: number | null): Promise<Record<string, unknown>[]> {
  const res = await fetch('https://api.apify.com/v2/acts/nwua9Gu5YrADL7ZDj/run-sync-get-dataset-items?token=' + key, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      searchStringsArray: [query],
      maxCrawledPlacesPerSearch: 30,
      language: 'en',
      ...(lat && lng ? { customGeolocation: { latitude: lat, longitude: lng, zoom: 14 } } : {}),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Apify error (${res.status}): ${redactSecrets(errText).slice(0, 300)}`);
  }

  const items = await res.json();
  if (!Array.isArray(items)) return [];
  console.log(`[scan-areas] Apify returned ${items.length} results for "${query}"`);

  return items.map((item: Record<string, unknown>) => ({
    name: item.title,
    full_address: item.address,
    city: item.city,
    country: item.countryCode,
    phone: item.phone || item.phoneUnformatted,
    email: Array.isArray(item.emails) && item.emails.length > 0 ? item.emails[0] : null,
    site: item.website,
    rating: item.totalScore,
    reviews: item.reviewsCount,
    google_maps_url: item.url,
    social_links: [],
    _provider: 'apify',
  }));
}

// ─── PARSE RESULT — matches working scraper's field mapping ─
function parseResult(item: Record<string, unknown>, areaName: string, country: string, niche: string) {
  if (!item.name) return null;

  const emailRaw = item.email || item.email_1 || item.contact_email
    || (Array.isArray(item.emails) && item.emails.length > 0 ? item.emails[0] : null)
    || (Array.isArray(item.emails_and_contacts) && item.emails_and_contacts.length > 0 ? item.emails_and_contacts[0] : null);

  const phoneRaw = item.phone || item.phone_1
    || (Array.isArray(item.phones) && item.phones.length > 0 ? item.phones[0] : null);

  const socialLinks = Array.isArray(item.social_links) ? (item.social_links as string[]) : [];
  const igFromSocial = socialLinks.find(l => typeof l === 'string' && l.includes('instagram.com')) || null;
  const igFromField = typeof item.instagram === 'string' ? item.instagram : null;

  return {
    business_name: String(item.name || 'Unknown'),
    address: item.full_address ? String(item.full_address) : (item.address ? String(item.address) : null),
    city: item.city ? String(item.city) : null,
    country: item.country ? String(item.country) : country,
    phone: phoneRaw ? String(phoneRaw) : null,
    email: typeof emailRaw === 'string' ? emailRaw : null,
    website: item.site ? String(item.site) : (item.website ? String(item.website) : null),
    instagram_url: igFromSocial || igFromField,
    google_rating: typeof item.rating === 'number' ? item.rating : null,
    google_review_count: typeof item.reviews === 'number' ? item.reviews : (typeof item.reviews_count === 'number' ? item.reviews_count : null),
    google_maps_url: item.google_maps_url ? String(item.google_maps_url) : null,
    source: 'google_maps',
    niche,
    area_source: areaName,
  };
}

// ─── QUALIFICATION SCORE ───────────────────────────────────
function calculateQualificationScore(lead: Record<string, unknown>, tier: number): { score: number; breakdown: string } {
  let score = 0;
  const checks: string[] = [];
  const name = String(lead.business_name || '?');
  const rating = lead.google_rating as number | null;
  const reviews = lead.google_review_count as number | null;
  const hasWebsite = !!(lead.website && String(lead.website).length > 5);
  const hasEmail = !!(lead.email && String(lead.email).includes('@'));
  const hasPhone = !!(lead.phone && String(lead.phone).length >= 7);

  score += 25;
  checks.push('base:+25');

  if (tier === 1) { score += 10; checks.push('tier1:+10'); }
  else if (tier === 2) { score += 7; checks.push('tier2:+7'); }
  else { score += 5; checks.push('tier3:+5'); }

  if (rating && rating >= 4.5) { score += 10; checks.push(`rating(${rating}):+10`); }
  else if (rating && rating >= 4.0) { score += 7; checks.push(`rating(${rating}):+7`); }
  else if (rating && rating >= 3.0) { score += 3; checks.push(`rating(${rating}):+3`); }
  else { checks.push(`rating(${rating ?? 'none'}):+0`); }

  if (reviews && reviews >= 100) { score += 10; checks.push(`reviews(${reviews}):+10`); }
  else if (reviews && reviews >= 30) { score += 7; checks.push(`reviews(${reviews}):+7`); }
  else if (reviews && reviews >= 10) { score += 5; checks.push(`reviews(${reviews}):+5`); }
  else if (reviews && reviews > 0) { score += 2; checks.push(`reviews(${reviews}):+2`); }
  else { checks.push('reviews(0):+0'); }

  if (hasWebsite) { score += 8; checks.push('website:+8'); }
  else { checks.push('website:+0'); }

  if (hasPhone) { score += 8; checks.push('phone:+8'); }
  else { checks.push('phone:+0'); }

  if (hasEmail) { score += 7; checks.push('email:+7'); }
  else { checks.push('email(none):+0'); }

  if (hasWebsite || hasPhone) { score += 5; checks.push('reachable:+5'); }
  else { checks.push('reachable:+0 (NO CONTACT METHOD)'); }

  const finalScore = Math.min(score, 100);
  const verdict = finalScore >= 40 ? 'QUALIFIED' : 'REJECTED';
  const breakdown = `[${verdict}] ${name}: ${finalScore}/100 — ${checks.join(', ')}`;

  return { score: finalScore, breakdown };
}

// ─── MAIN HANDLER ──────────────────────────────────────────
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    const session = await authOr401();
    if (session instanceof NextResponse) {
      return cronOrUnauthorized(request) || session;
    }
  }
  try {
    const { searchParams } = new URL(request.url);
    const count = clampScanCount(searchParams.get('count'));
    const areaId = searchParams.get('area_id');
    const nicheParam = searchParams.get('niche');

    let areas: Record<string, unknown>[] | null;
    if (areaId) {
      const { data } = await supabase
        .from('affluent_areas')
        .select('*')
        .eq('id', areaId)
        .eq('active', true);
      areas = data;
    } else {
      const { data } = await supabase
        .from('affluent_areas')
        .select('*')
        .eq('active', true)
        .order('scan_priority', { ascending: true })
        .order('last_scanned', { ascending: true, nullsFirst: true })
        .limit(count);
      areas = data;
    }

    if (!areas || areas.length === 0) {
      return NextResponse.json({ message: 'No areas to scan', areas_scanned: 0 });
    }

    const results: { area_name: string; found: number; qualified: number; provider: string; errors: string[]; scanned: boolean }[] = [];
    let totalFound = 0;
    let totalQualified = 0;
    let totalDuplicates = 0;
    let failedAreas = 0;
    const successfulAreaIds: string[] = [];

    for (const area of areas) {
      const areaErrors: string[] = [];
      const nicheLabel = nicheParam || 'aesthetic clinic';

      const searchTerms = nicheParam
        ? [`${nicheParam} ${area.area_name}`]
        : [area.search_term_1, area.search_term_2, area.search_term_3].filter(Boolean) as string[];

      let rawResults: Record<string, unknown>[] = [];
      let provider: SearchProvider = 'google_places';
      let searchFailed = false;
      let searchComplete = true;

      try {
        const search = await searchAreaBusinesses(
          searchTerms,
          area.latitude as number | null,
          area.longitude as number | null,
          area.country as string | null,
        );
        rawResults = search.items;
        provider = search.provider;
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        areaErrors.push(msg);
        console.error(`[scan-areas] Search failed for ${area.area_name}: ${msg}`);
        if (err instanceof PartialAreaSearchError && err.items.length > 0) {
          rawResults = err.items;
          provider = err.provider;
          searchComplete = false;
        } else {
          searchFailed = true;
        }
        failedAreas += 1;
      }

      if (!shouldMarkAreaScanned(searchFailed)) {
        results.push({
          area_name: area.area_name as string,
          found: 0,
          qualified: 0,
          provider,
          errors: areaErrors,
          scanned: false,
        });
        continue;
      }

      const allLeads: Record<string, unknown>[] = [];
      const seenNames = new Set<string>();

      for (const item of rawResults) {
        const lead = parseResult(item, area.area_name as string, area.country as string, nicheLabel);
        if (!lead) continue;
        const nameKey = lead.business_name.toLowerCase().trim();
        if (seenNames.has(nameKey)) continue;
        seenNames.add(nameKey);
        allLeads.push(lead);
      }

      console.log(`[scan-areas] ${area.area_name}: ${allLeads.length} unique leads from ${provider}`);

      const newLeads: Record<string, unknown>[] = [];
      for (const lead of allLeads) {
        const bizName = lead.business_name as string;
        const { data: existing } = await supabase
          .from('leads')
          .select('id')
          .ilike('business_name', bizName)
          .limit(1)
          .maybeSingle();

        if (existing) {
          totalDuplicates++;
          continue;
        }
        newLeads.push(lead);
      }

      console.log(`[scan-areas] ${area.area_name}: ${newLeads.length} new leads after dedup (${allLeads.length - newLeads.length} duplicates)`);

      let areaQualified = 0;
      for (const lead of newLeads) {
        const { score: qualScore, breakdown } = calculateQualificationScore(lead, area.affluent_tier as number);
        console.log(`[scan-areas] ${breakdown}`);

        if (qualScore >= 40) {
          const insertPayload = {
            business_name: lead.business_name,
            niche: lead.niche || nicheLabel,
            address: lead.address || null,
            city: lead.city || null,
            country: lead.country || null,
            phone: lead.phone || null,
            email: lead.email || null,
            website: lead.website || null,
            instagram_url: lead.instagram_url || null,
            google_rating: lead.google_rating || null,
            google_review_count: lead.google_review_count || null,
            google_maps_url: lead.google_maps_url || null,
            source: 'google_maps',
            area_source: lead.area_source || area.area_name,
            qualification_score: qualScore,
            pipeline_stage: 'new',
          };

          const { error } = await supabase.from('leads').insert(insertPayload);
          if (error) {
            console.error(`[scan-areas] Insert error for "${lead.business_name}":`, error.message);
            areaErrors.push(`Insert failed: ${lead.business_name} — ${error.message}`);
          } else {
            areaQualified++;
          }
        }
      }

      console.log(`[scan-areas] ${area.area_name}: ${areaQualified} qualified leads saved to DB`);

      totalFound += newLeads.length;
      totalQualified += areaQualified;

      if (!searchComplete) {
        results.push({
          area_name: area.area_name as string,
          found: newLeads.length,
          qualified: areaQualified,
          provider,
          errors: areaErrors,
          scanned: false,
        });
        continue;
      }

      await supabase
        .from('affluent_areas')
        .update({
          last_scanned: new Date().toISOString(),
          times_scanned: ((area.times_scanned as number) || 0) + 1,
          total_prospects_found: ((area.total_prospects_found as number) || 0) + newLeads.length,
          qualified_prospects_found: ((area.qualified_prospects_found as number) || 0) + areaQualified,
        })
        .eq('id', area.id);

      successfulAreaIds.push(area.id as string);
      results.push({
        area_name: area.area_name as string,
        found: newLeads.length,
        qualified: areaQualified,
        provider,
        errors: areaErrors,
        scanned: true,
      });
    }

    const runStatus = scanRunStatus(failedAreas);
    await supabase.from('scan_schedule').insert({
      scan_date: new Date().toISOString().split('T')[0],
      area_ids: successfulAreaIds.length > 0 ? successfulAreaIds : areas.map((a) => a.id as string),
      status: runStatus,
      leads_found: totalFound,
      qualified_leads: totalQualified,
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    });

    const payload = {
      areas_scanned: successfulAreaIds.length,
      areas_failed: failedAreas,
      total_found: totalFound,
      qualified: totalQualified,
      duplicates_skipped: totalDuplicates,
      niche: nicheParam || 'default (from database)',
      status: runStatus,
      areas: results,
      error: failedAreas > 0
        ? `Search failed for ${failedAreas} area${failedAreas === 1 ? '' : 's'}. Failed areas were not marked scanned.`
        : undefined,
    };

    if (failedAreas > 0) {
      return NextResponse.json(payload, { status: 502 });
    }

    return NextResponse.json(payload);
  } catch (err) {
    const details = redactSecrets(err instanceof Error ? err.message : String(err));
    console.error('[scan-areas] Fatal error:', details);
    return NextResponse.json({ error: 'Scan failed', details }, { status: 500 });
  }
}