// Shared Hunt Mode ad qualification. Resolves a Facebook Page ID from stored
// IDs or URLs, falls back to a page-name-verified Ad Library search, and never
// treats a missing token or failed Meta call as "not running ads".

import { supabaseAdmin } from '@/lib/supabase-admin';
import { metaCountryCode } from '@/lib/country';
import { extractFbPageIdFromUrl, resolveFacebookPageId } from '@/lib/facebook-page';
import {
  adActivityFromMetaStatus,
  carryAdHistory,
  fetchActiveAdsByPageId,
  fetchAllAdsByPageId,
  searchAdsByVerifiedPageName,
  summariseAds,
  type AdSummary,
  type MetaLookupStatus,
} from '@/lib/meta-ads';

export interface HuntAdCheckInput {
  lead_id: string;
  business_name: string;
  country: string | null;
  fb_page_id?: string | null;
  fb_page_url?: string | null;
}

export interface HuntAdCheckResult {
  lead_id: string;
  status: MetaLookupStatus;
  ad_activity: 'active' | 'none' | 'unknown' | 'not_checked';
  ads_active: boolean | null;
  ad_count: number | null;
  ad_days_running: number | null;
  page_id: string | null;
  summary: AdSummary | null;
}

export async function resolveLeadPageId(input: {
  fb_page_id?: string | null;
  fb_page_url?: string | null;
}): Promise<string | null> {
  if (input.fb_page_id && /^\d{6,}$/.test(input.fb_page_id)) return input.fb_page_id;
  const fromUrl = extractFbPageIdFromUrl(input.fb_page_url);
  if (fromUrl) return fromUrl;
  if (input.fb_page_url) return resolveFacebookPageId(input.fb_page_url);
  return null;
}

export async function qualifyLeadAds(input: HuntAdCheckInput): Promise<HuntAdCheckResult> {
  const country = metaCountryCode(input.country);
  let pageId = await resolveLeadPageId(input);

  if (pageId) {
    const active = await fetchActiveAdsByPageId(pageId, country, 25);
    if (active.status !== 'ok') {
      return unknownResult(input.lead_id, active.status, pageId);
    }
    const all = active.ads.length > 0 ? await fetchAllAdsByPageId(pageId, country, 100) : { status: 'ok' as const, ads: [] };
    // Keep a confirmed active-ad result even if history lookup fails, but do not
    // invent first_ever_ad_date / total_ads_all_time from the current ads alone.
    const history = all.status === 'ok' ? all.ads : null;
    const summary = summariseAds(active.ads, history, pageId);
    return {
      lead_id: input.lead_id,
      status: 'ok',
      ad_activity: adActivityFromMetaStatus('ok', summary.ads_active),
      ads_active: summary.ads_active,
      ad_count: summary.ad_count,
      ad_days_running: summary.ad_days_running,
      page_id: pageId,
      summary,
    };
  }

  const fallback = await searchAdsByVerifiedPageName(input.business_name, country, 50);
  if (fallback.status !== 'ok') {
    return unknownResult(input.lead_id, fallback.status, null);
  }
  if (!fallback.page_id) {
    // A keyword search with no verified page_name match is not proof of no ads.
    return {
      lead_id: input.lead_id,
      status: 'ok',
      ad_activity: 'unknown',
      ads_active: null,
      ad_count: null,
      ad_days_running: null,
      page_id: null,
      summary: null,
    };
  }

  pageId = fallback.page_id;
  const all = await fetchAllAdsByPageId(pageId, country, 100);
  const history = all.status === 'ok' ? all.ads : null;
  const summary = summariseAds(fallback.ads, history, pageId);
  return {
    lead_id: input.lead_id,
    status: 'ok',
    ad_activity: adActivityFromMetaStatus('ok', summary.ads_active),
    ads_active: summary.ads_active,
    ad_count: summary.ad_count,
    ad_days_running: summary.ad_days_running,
    page_id: pageId,
    summary,
  };
}

function unknownResult(leadId: string, status: MetaLookupStatus, pageId: string | null): HuntAdCheckResult {
  return {
    lead_id: leadId,
    status,
    ad_activity: adActivityFromMetaStatus(status, null),
    ads_active: null,
    ad_count: null,
    ad_days_running: null,
    page_id: pageId,
    summary: null,
  };
}

export async function persistLeadAdCheck(result: HuntAdCheckResult, businessName: string, country: string): Promise<void> {
  const now = new Date().toISOString();

  const [{ data: existingIntel }, { data: existingEnrich }] = await Promise.all([
    supabaseAdmin
      .from('hunt_ad_intel')
      .select('first_ever_ad_date, total_ads_all_time')
      .eq('lead_id', result.lead_id)
      .maybeSingle(),
    supabaseAdmin
      .from('hunt_enrichment')
      .select('fb_page_id')
      .eq('lead_id', result.lead_id)
      .maybeSingle(),
  ]);
  const previous = (existingIntel || {}) as { first_ever_ad_date: string | null; total_ads_all_time: number | null };
  const previousPageId = (existingEnrich as { fb_page_id?: string | null } | null)?.fb_page_id || null;
  const kept = carryAdHistory({
    previousPageId,
    nextPageId: result.page_id,
    previousDate: previous.first_ever_ad_date,
    previousCount: previous.total_ads_all_time,
  });
  const keptHistoryDate = kept.first_ever_ad_date;
  const keptHistoryCount = kept.total_ads_all_time;

  if (result.page_id) {
    await supabaseAdmin.from('hunt_enrichment').update({
      fb_page_id: result.page_id,
      updated_at: now,
    }).eq('lead_id', result.lead_id);
  }

  await supabaseAdmin.from('leads').update({
    ad_activity: result.ad_activity,
    updated_at: now,
  }).eq('id', result.lead_id);

  if (result.status !== 'ok' || !result.summary) {
    await supabaseAdmin.from('hunt_ad_intel').upsert({
      lead_id: result.lead_id,
      ads_active: null,
      ad_count: null,
      earliest_ad_start: null,
      ad_days_running: null,
      ad_copy_samples: [],
      ad_platforms: [],
      library_url: result.page_id
        ? `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=ALL&view_all_page_id=${result.page_id}`
        : null,
      first_ever_ad_date: keptHistoryDate,
      total_ads_all_time: keptHistoryCount,
      checked_at: now,
    }, { onConflict: 'lead_id' });
    return;
  }

  const summary = result.summary;
  await supabaseAdmin.from('hunt_ad_intel').upsert({
    lead_id: result.lead_id,
    ads_active: summary.ads_active,
    ad_count: summary.ad_count,
    earliest_ad_start: summary.earliest_ad_start,
    ad_days_running: summary.ad_days_running,
    ad_copy_samples: summary.ad_copy_samples,
    ad_platforms: summary.ad_platforms,
    library_url: summary.library_url,
    first_ever_ad_date: summary.first_ever_ad_date ?? keptHistoryDate,
    total_ads_all_time: summary.total_ads_all_time ?? keptHistoryCount,
    checked_at: now,
  }, { onConflict: 'lead_id' });

  if (summary.ads_active && result.page_id) {
    await supabaseAdmin.from('ad_snapshots').upsert({
      fb_page_id: result.page_id,
      page_name: businessName,
      snapshot_date: now.slice(0, 10),
      active_ad_count: summary.ad_count,
      ad_ids: [],
      treatment_keywords: [],
      country,
    }, { onConflict: 'fb_page_id,snapshot_date' });
  }
}
