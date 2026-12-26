// Hunt Mode scoring — Sections 6 + 11.3 of the spec merged.
// Server-only. Reads leads + hunt_enrichment + hunt_ad_intel and writes hunt_scores.

import { supabaseAdmin } from '@/lib/supabase-admin';
import { computeHuntScore, type HuntScoreComputation } from '@/lib/hunt-scoring-core';

export type { HuntScoreComputation };

export interface ScoreResult {
  lead_id: string;
  device_score: number;
  ad_score: number;
  booking_score: number;
  established_score: number;
  establishment_index: number;
  longevity_score: number;
  penalty: number;
  total_score: number;
  band: 'hot' | 'warm' | 'cold' | 'disqualified';
}

interface LeadRow {
  id: string;
  business_name: string;
  country: string | null;
  website: string | null;
  seed_source: string | null;
  niche: string | null;
  audit_score: number | null;
  google_rating: number | null;
  google_review_count: number | null;
}

interface EnrichmentRow {
  fetch_ok: boolean | null;
  tier_a_count: number | null;
  tier_b_count: number | null;
  generic_kit_only: boolean | null;
  booking_system: string | null;
  has_other_agency: boolean | null;
  google_rating: number | null;
  google_review_count: number | null;
  multi_location: boolean | null;
  instagram_followers: number | null;
  incorporation_date: string | null;
  company_status: string | null;
  domain_created: string | null;
}

interface AdIntelRow {
  ads_active: boolean | null;
  ad_count: number | null;
  ad_days_running: number | null;
  first_ever_ad_date: string | null;
  checked_at: string | null;
}

export async function scoreLead(leadId: string): Promise<ScoreResult | null> {
  const [{ data: leadRaw }, { data: enRaw }, { data: adRaw }] = await Promise.all([
    supabaseAdmin.from('leads').select('id, business_name, country, website, seed_source, niche, audit_score, google_rating, google_review_count').eq('id', leadId).maybeSingle(),
    supabaseAdmin.from('hunt_enrichment').select('fetch_ok, tier_a_count, tier_b_count, generic_kit_only, booking_system, has_other_agency, google_rating, google_review_count, multi_location, instagram_followers, incorporation_date, company_status, domain_created').eq('lead_id', leadId).maybeSingle(),
    supabaseAdmin.from('hunt_ad_intel').select('ads_active, ad_count, ad_days_running, first_ever_ad_date, checked_at').eq('lead_id', leadId).maybeSingle(),
  ]);

  const lead = leadRaw as LeadRow | null;
  if (!lead) return null;
  const en = (enRaw || {}) as EnrichmentRow;
  const ad = (adRaw || {}) as AdIntelRow;
  const adsChecked = !!adRaw && (ad.ads_active === true || ad.ads_active === false);

  const computed = computeHuntScore({
    country: lead.country,
    website: lead.website,
    seed_source: lead.seed_source,
    niche: lead.niche,
    business_name: lead.business_name,
    audit_score: lead.audit_score,
    fetch_ok: en.fetch_ok,
    tier_a_count: en.tier_a_count,
    tier_b_count: en.tier_b_count,
    generic_kit_only: en.generic_kit_only,
    booking_system: en.booking_system,
    has_other_agency: en.has_other_agency,
    google_rating: en.google_rating ?? lead.google_rating,
    google_review_count: en.google_review_count ?? lead.google_review_count,
    multi_location: en.multi_location,
    instagram_followers: en.instagram_followers,
    incorporation_date: en.incorporation_date,
    company_status: en.company_status,
    domain_created: en.domain_created,
    ads_active: ad.ads_active,
    ads_checked: adsChecked,
    ad_count: ad.ad_count,
    ad_days_running: ad.ad_days_running,
    first_ever_ad_date: ad.first_ever_ad_date,
  });

  const row: ScoreResult = {
    lead_id: leadId,
    device_score: computed.device_score,
    ad_score: computed.ad_score,
    booking_score: computed.booking_score,
    established_score: computed.established_score,
    establishment_index: computed.establishment_index,
    longevity_score: computed.longevity_score,
    penalty: computed.penalty,
    total_score: computed.total_score,
    band: computed.band,
  };

  await supabaseAdmin.from('hunt_scores').upsert({
    ...row,
    scored_at: new Date().toISOString(),
  }, { onConflict: 'lead_id' });

  return row;
}

export async function scoreLeads(leadIds: string[]): Promise<ScoreResult[]> {
  const out: ScoreResult[] = [];
  for (const id of leadIds) {
    const r = await scoreLead(id);
    if (r) out.push(r);
  }
  return out;
}

export { computeHuntScore };
