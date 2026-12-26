import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { authOr401 } from '@/lib/api-auth';
import { metaCountryCode } from '@/lib/country';
import { qualifyLeadAds, persistLeadAdCheck } from '@/lib/hunt-ads';
import { metaAdLibraryToken } from '@/lib/meta-ads';

// ═══════════════════════════════════════════════════════
// /api/hunt/ad-check
// Mode 2: per-lead ad qualification via Meta Ad Library.
// Resolves numeric Page IDs from stored IDs or Facebook URLs, then falls
// back to a page-name-verified Ad Library search. Missing tokens and failed
// Meta calls are recorded as unknown / not_checked — never "not running ads".
// ═══════════════════════════════════════════════════════

interface AdCheckRequest {
  lead_ids?: string[];
  limit?: number;
  refetch?: boolean;
}

interface LeadJoin {
  id: string;
  business_name: string;
  country: string | null;
  hunt_enrichment: { fb_page_id: string | null; fb_page_url: string | null } | Array<{ fb_page_id: string | null; fb_page_url: string | null }> | null;
}

function enrichmentOf(lead: LeadJoin): { fb_page_id: string | null; fb_page_url: string | null } | null {
  const raw = lead.hunt_enrichment;
  if (!raw) return null;
  return Array.isArray(raw) ? raw[0] || null : raw;
}

export async function POST(request: NextRequest) {
  const auth = await authOr401();
  if (auth instanceof NextResponse) return auth;

  const body = (await request.json().catch(() => ({}))) as AdCheckRequest;
  const limit = Math.min(100, body.limit || 20);
  const refetch = !!body.refetch;
  const hasToken = !!metaAdLibraryToken();

  let leadQuery = supabaseAdmin
    .from('leads')
    .select('id, business_name, country, hunt_enrichment:hunt_enrichment(fb_page_id, fb_page_url)')
    .limit(500);
  if (body.lead_ids && body.lead_ids.length > 0) {
    leadQuery = leadQuery.in('id', body.lead_ids);
  }
  const { data: rawLeads } = await leadQuery;
  const leads = (rawLeads || []) as unknown as LeadJoin[];

  // Include leads with a stored Page ID, a Facebook URL, or a business name
  // that can be verified against Ad Library page_name.
  const candidates = leads
    .filter(l => {
      const en = enrichmentOf(l);
      return !!(en?.fb_page_id || en?.fb_page_url || l.business_name);
    })
    .slice(0, limit);

  if (!refetch) {
    const ids = candidates.map(l => l.id);
    if (ids.length > 0) {
      const { data: existing } = await supabaseAdmin
        .from('hunt_ad_intel')
        .select('lead_id, ads_active')
        .in('lead_id', ids);
      const skipSet = new Set(
        (existing || [])
          .filter(r => (r as { ads_active: boolean | null }).ads_active === true || (r as { ads_active: boolean | null }).ads_active === false)
          .map(r => (r as { lead_id: string }).lead_id),
      );
      const filtered = candidates.filter(l => !skipSet.has(l.id));
      candidates.splice(0, candidates.length, ...filtered);
    }
  }

  if (candidates.length === 0) {
    return NextResponse.json({
      success: true,
      processed: 0,
      message: leads.length === 0
        ? 'No leads available for ad-check.'
        : 'All matching leads already have a completed hunt_ad_intel check; use refetch=true to re-run.',
      token_configured: hasToken,
    });
  }

  const results: Array<{
    lead_id: string;
    ads_active: boolean | null;
    ad_count: number | null;
    ad_days_running: number | null;
    ad_activity: string;
  }> = [];

  for (const lead of candidates) {
    const en = enrichmentOf(lead);
    const country = metaCountryCode(lead.country);
    const checked = await qualifyLeadAds({
      lead_id: lead.id,
      business_name: lead.business_name,
      country: lead.country,
      fb_page_id: en?.fb_page_id,
      fb_page_url: en?.fb_page_url,
    });
    await persistLeadAdCheck(checked, lead.business_name, country);
    results.push({
      lead_id: lead.id,
      ads_active: checked.ads_active,
      ad_count: checked.ad_count,
      ad_days_running: checked.ad_days_running,
      ad_activity: checked.ad_activity,
    });
  }

  return NextResponse.json({
    success: true,
    processed: results.length,
    token_configured: hasToken,
    ...(!hasToken && { warning: 'META_AD_LIBRARY_TOKEN not set — leads recorded as not_checked / unknown, not as "not running ads". Add the token and refetch to see real data.' }),
    ads_active_count: results.filter(r => r.ads_active === true).length,
    unknown_count: results.filter(r => r.ad_activity === 'unknown' || r.ad_activity === 'not_checked').length,
    results,
  });
}
