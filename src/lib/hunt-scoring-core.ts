// Pure Hunt Mode scoring. No database imports — unit tests call this directly.
// Aesthetic devices are an optional bonus, never a gate that disqualifies
// dentists or other high-ticket clinics.

import { isUKCountry } from './country';
import { isAestheticsNiche } from './niche-label';

export interface HuntScoreInput {
  country?: string | null;
  website?: string | null;
  seed_source?: string | null;
  niche?: string | null;
  business_name?: string | null;
  audit_score?: number | null;
  fetch_ok?: boolean | null;
  tier_a_count?: number | null;
  tier_b_count?: number | null;
  generic_kit_only?: boolean | null;
  booking_system?: string | null;
  has_other_agency?: boolean | null;
  google_rating?: number | null;
  google_review_count?: number | null;
  multi_location?: boolean | null;
  instagram_followers?: number | null;
  incorporation_date?: string | null;
  company_status?: string | null;
  domain_created?: string | null;
  ads_active?: boolean | null;
  ads_checked?: boolean;
  ad_count?: number | null;
  ad_days_running?: number | null;
  first_ever_ad_date?: string | null;
}

export interface HuntScoreComputation {
  device_score: number;
  ad_score: number;
  booking_score: number;
  website_score: number;
  established_score: number;
  establishment_index: number;
  longevity_score: number;
  penalty: number;
  total_score: number;
  band: 'hot' | 'warm' | 'cold' | 'disqualified';
  isUK: boolean;
}

function deviceBonus(tierA: number, tierB: number): number {
  // Optional aesthetics bonus. Dentists with zero devices score 0 here, not DQ.
  const a = Math.min(tierA, 2) * 8;
  const b = Math.min(tierB, 2) * 4;
  return Math.min(20, a + b);
}

function adScore(active: boolean, days: number | null, count: number): number {
  let s = 0;
  if (active) s += 40;
  if (active && days !== null && days >= 60) s += 10;
  if (active && count >= 3) s += 10;
  return s;
}

function bookingScore(system: string | null): number {
  if (!system) return 0;
  if (['Zenoti', 'Pabau', 'Phorest', 'Aesthetic Nurse Software', 'Dentally', 'Software of Excellence', 'Exact'].includes(system)) return 10;
  if (['Timely'].includes(system)) return 5;
  if (['Fresha', 'Calendly', 'Setmore', 'Square Appointments'].includes(system)) return 2;
  return 0;
}

function websiteOpportunity(auditScore: number | null | undefined, hasWebsite: boolean): number {
  if (auditScore != null) {
    if (auditScore < 40) return 40;
    if (auditScore < 55) return 32;
    if (auditScore < 70) return 22;
    if (auditScore < 85) return 12;
    return 4;
  }
  if (!hasWebsite) return 28;
  return 16;
}

function buyerQuality(reviews: number | null | undefined, rating: number | null | undefined): number {
  const r = reviews ?? 0;
  let s = 0;
  if (r >= 100) s += 10;
  else if (r >= 40) s += 8;
  else if (r >= 20) s += 6;
  else if (r >= 10) s += 3;
  if (rating != null) {
    if (rating >= 4.5) s += 5;
    else if (rating >= 4.3) s += 4;
    else if (rating >= 4.0) s += 2;
  }
  return s;
}

function penalty(input: {
  generic_kit_only: boolean;
  tier_a_count: number;
  tier_b_count: number;
  has_other_agency: boolean;
  niche?: string | null;
  business_name?: string | null;
}): number {
  let p = 0;
  // Generic kit is a mild aesthetics signal only — never a dentist DQ.
  if (
    input.generic_kit_only &&
    input.tier_a_count === 0 &&
    input.tier_b_count === 0 &&
    isAestheticsNiche(input.niche, input.business_name)
  ) {
    p += 8;
  }
  if (input.has_other_agency) p += 15;
  return p;
}

function bucketAdvertisingHistory(days_ago: number | null): number {
  if (days_ago === null) return 0;
  if (days_ago < 30) return 0;
  if (days_ago < 180) return 20;
  if (days_ago < 540) return 50;
  if (days_ago < 1095) return 80;
  return 100;
}

function bucketAge(years: number | null): number {
  if (years === null) return 0;
  if (years < 1) return 0;
  if (years < 2) return 30;
  if (years < 4) return 60;
  if (years < 7) return 85;
  return 100;
}

function bucketReviewDepth(reviews: number | null): number {
  const r = reviews ?? 0;
  if (r < 15) return 0;
  if (r < 40) return 30;
  if (r < 100) return 60;
  if (r < 250) return 85;
  return 100;
}

function bucketMultiLocation(multi: boolean): number {
  return multi ? 100 : 0;
}

export function establishmentIndex(input: {
  isUK: boolean;
  first_ever_ad_date: string | null;
  ads_checked?: boolean;
  ads_active?: boolean | null;
  incorporation_date: string | null;
  domain_created: string | null;
  google_review_count: number | null;
  multi_location: boolean;
}): number {
  const now = Date.now();
  const daysSince = (iso: string | null): number | null =>
    iso ? Math.floor((now - new Date(iso).getTime()) / (1000 * 60 * 60 * 24)) : null;
  const yearsSince = (iso: string | null): number | null => {
    const d = daysSince(iso);
    return d === null ? null : d / 365.25;
  };

  const signals: Array<{ value: number; weight: number }> = [];

  // A confirmed active-ad check with no first-ever date means history was not
  // measured. Do not treat that as zero advertising history.
  const adHistoryAvailable = !!input.first_ever_ad_date
    || (input.ads_checked === true && input.ads_active !== true);
  if (adHistoryAvailable) {
    signals.push({
      value: bucketAdvertisingHistory(daysSince(input.first_ever_ad_date)),
      weight: input.isUK ? 0.35 : 0.40,
    });
  }

  if (input.isUK) {
    if (input.incorporation_date) {
      signals.push({ value: bucketAge(yearsSince(input.incorporation_date)), weight: 0.30 });
    }
  } else if (input.domain_created) {
    signals.push({ value: bucketAge(yearsSince(input.domain_created)), weight: 0.25 });
  }

  if (input.google_review_count != null) {
    signals.push({ value: bucketReviewDepth(input.google_review_count), weight: 0.25 });
  }

  signals.push({ value: bucketMultiLocation(input.multi_location), weight: 0.10 });

  const totalWeight = signals.reduce((s, x) => s + x.weight, 0);
  if (totalWeight <= 0) return 0;
  const weighted = signals.reduce((s, x) => s + x.value * x.weight, 0);
  return Math.round(weighted / totalWeight);
}

export function chooseBand(
  total: number,
  estIdx: number,
  company_status: string | null,
  isUK: boolean,
): 'hot' | 'warm' | 'cold' | 'disqualified' {
  if (isUK && company_status && company_status !== 'active') return 'disqualified';
  if (estIdx < 30) return total >= 40 ? 'cold' : 'disqualified';
  if (total >= 110) return 'hot';
  if (total >= 75) return 'warm';
  if (total >= 40) return 'cold';
  return 'disqualified';
}

export function computeHuntScore(input: HuntScoreInput): HuntScoreComputation {
  const isUK = isUKCountry(input.country);
  const device = deviceBonus(input.tier_a_count || 0, input.tier_b_count || 0);
  const adsChecked = input.ads_checked === true || input.ads_active === true || input.ads_active === false;
  const activeAds = input.ads_active === true || input.seed_source === 'ad_library';
  const ads = adScore(activeAds, input.ad_days_running ?? null, input.ad_count || 0);
  const booking = bookingScore(input.booking_system ?? null);
  const website = websiteOpportunity(input.audit_score, !!input.website);
  const buyer = buyerQuality(input.google_review_count, input.google_rating);

  const pen = penalty({
    generic_kit_only: !!input.generic_kit_only,
    tier_a_count: input.tier_a_count || 0,
    tier_b_count: input.tier_b_count || 0,
    has_other_agency: !!input.has_other_agency,
    niche: input.niche,
    business_name: input.business_name,
  });

  const estIdx = establishmentIndex({
    isUK,
    first_ever_ad_date: input.first_ever_ad_date ?? null,
    ads_checked: adsChecked,
    ads_active: input.ads_active ?? null,
    incorporation_date: input.incorporation_date ?? null,
    domain_created: input.domain_created ?? null,
    google_review_count: input.google_review_count ?? null,
    multi_location: !!input.multi_location,
  });

  const established = Math.round(estIdx * 0.4);
  const longevity = input.ad_days_running ? Math.min(20, Math.floor(input.ad_days_running / 30) * 5) : 0;
  const extras = (input.multi_location ? 15 : 0) + ((input.instagram_followers || 0) >= 5000 ? 5 : 0);

  const total = device + ads + website + buyer + established + booking + extras - pen;
  const band = chooseBand(total, estIdx, input.company_status || null, isUK);

  return {
    device_score: device,
    ad_score: ads,
    booking_score: booking,
    website_score: website,
    established_score: established + extras,
    establishment_index: estIdx,
    longevity_score: longevity,
    penalty: pen,
    total_score: total,
    band,
    isUK,
  };
}

export function ranksAbove(
  a: HuntScoreInput,
  b: HuntScoreInput,
): boolean {
  return computeHuntScore(a).total_score > computeHuntScore(b).total_score;
}
