// WebRevamp Pro CSV handoff. Keep this file free of React / Supabase so
// export formatting can be unit-tested.

import { topWebsiteFlaws, isWeakWebsite, type AuditChecks } from './audit-score';

export const WEBREVAMP_CSV_HEADERS = [
  'Business Name',
  'Niche',
  'City',
  'Website URL',
  'Instagram or Facebook URL',
  'Phone',
  'Email or Contact URL',
  'Google Rating',
  'Review Count',
  'Active Ads Proof',
  'Top 2 Website Flaws',
] as const;

export interface WebRevampLead {
  business_name: string;
  niche?: string | null;
  city?: string | null;
  website?: string | null;
  instagram_url?: string | null;
  facebook_url?: string | null;
  phone?: string | null;
  phone_formatted?: string | null;
  email?: string | null;
  google_rating?: number | null;
  google_review_count?: number | null;
  audit_score?: number | null;
  audit_data?: AuditChecks | null;
  ads_active?: boolean | null;
  ad_activity?: string | null;
  ad_count?: number | null;
  ad_days_running?: number | null;
  library_url?: string | null;
}

export function csvEscape(value: string | number | null | undefined): string {
  if (value == null) return '';
  const s = String(value);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function isAdRunning(lead: WebRevampLead): boolean {
  if (lead.ads_active === true) return true;
  const activity = (lead.ad_activity || '').toLowerCase();
  return activity === 'active' || activity === 'active_meta' || activity === 'active_google' || activity === 'active_both';
}

export function isAdRunningWeakWebsite(lead: WebRevampLead): boolean {
  return isAdRunning(lead) && isWeakWebsite(lead.audit_score, !!lead.website);
}

export function activeAdsProof(lead: WebRevampLead): string {
  if (isAdRunning(lead)) {
    const bits = [
      lead.ad_count != null ? `${lead.ad_count} active ads` : 'Active ads confirmed',
      lead.ad_days_running != null ? `running ${lead.ad_days_running} days` : null,
      lead.library_url || null,
    ].filter(Boolean);
    return bits.join(' · ');
  }
  if (lead.ads_active === false || (lead.ad_activity || '').toLowerCase() === 'none') {
    return 'Checked — no active ads';
  }
  return 'Ad status unknown';
}

export function contactOrEmail(lead: WebRevampLead): string {
  if (lead.email) return lead.email;
  if (lead.website) {
    const base = lead.website.startsWith('http') ? lead.website.replace(/\/$/, '') : `https://${lead.website.replace(/\/$/, '')}`;
    return `${base}/contact`;
  }
  return '';
}

export function socialUrl(lead: WebRevampLead): string {
  return lead.instagram_url || lead.facebook_url || '';
}

export function websiteFlawsCell(lead: WebRevampLead): string {
  const fromAudit = topWebsiteFlaws(lead.audit_data || null, 2);
  if (fromAudit.length > 0) return fromAudit.join('; ');
  if (!lead.website) return 'No website';
  if (lead.audit_score != null && lead.audit_score < 60) return `Weak website audit (${lead.audit_score}/100)`;
  if (lead.audit_score == null) return 'Website not yet audited';
  return '';
}

export function webRevampRow(lead: WebRevampLead): Array<string | number | null> {
  return [
    lead.business_name,
    lead.niche || '',
    lead.city || '',
    lead.website || '',
    socialUrl(lead),
    lead.phone_formatted || lead.phone || '',
    contactOrEmail(lead),
    lead.google_rating ?? '',
    lead.google_review_count ?? '',
    activeAdsProof(lead),
    websiteFlawsCell(lead),
  ];
}

export function buildWebRevampCsv(leads: WebRevampLead[], opts?: { adRunningWeakWebsiteOnly?: boolean }): string {
  const filtered = opts?.adRunningWeakWebsiteOnly ? leads.filter(isAdRunningWeakWebsite) : leads;
  const lines = [WEBREVAMP_CSV_HEADERS.join(',')];
  for (const lead of filtered) {
    lines.push(webRevampRow(lead).map(csvEscape).join(','));
  }
  return lines.join('\n');
}
