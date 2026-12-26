// Shared Hunt Mode ad qualification. Resolves a Facebook Page ID from stored
// IDs or URLs, falls back to a page-name-verified Ad Library search, and never
// treats a missing token or failed Meta call as "not running ads".

import { supabaseAdmin } from '@/lib/supabase-admin';
import { isoCountry } from '@/lib/country';
import { extractFbPageIdFromUrl, resolveFacebookPageId } from '@/lib/facebook-page';
import {
  adActivityFromMetaStatus,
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
  const country = isoCountry(input.country) || 'GB';
  let pageId = await resolveLeadPageId(input);

  if (pageId) {
    const active = await fetchActiveAdsByPageId(pageId, country, 25);
    if (active.status !== 'ok') {
      return unknownResult(input.lead_id, active.status, pageId);
    }
    const all = active.ads.length > 0 ? await fetchAllAdsByPageId(pageId, country, 100) : { status: 'ok' as const, ads: [] };
    if (all.status !== 'ok') {
      return unknownResult(input.lead_id, all.status, pageId);
    }
    const summary = summariseAds(active.ads, all.ads, pageId);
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
    // Search succeeded but no page_name match — we checked and did not verify ads.
    return {
      lead_id: input.lead_id,
      status: 'ok',
      ad_activity: 'none',
      ads_active: false,
      ad_count: 0,
      ad_days_running: null,
      page_id: null,
      summary: summariseAds([], [], 'unknown'),
    };
  }

  pageId = fallback.page_id;
  const all = await fetchAllAdsByPageId(pageId, country, 100);
  if (all.status !== 'ok') {
    return unknownResult(input.lead_id, all.status, pageId);
  }
  const summary = summariseAds(fallback.ads, all.ads, pageId);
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
      first_ever_ad_date: null,
      total_ads_all_time: null,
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
    first_ever_ad_date: summary.first_ever_ad_date,
    total_ads_all_time: summary.total_ads_all_time,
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
