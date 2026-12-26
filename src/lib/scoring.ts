export interface LeadScoreResult {
  total: number;
  grade: 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';
  priority: 'hot' | 'warm' | 'cold';
  factors: ScoreFactor[];
  recommendation: string;
}

interface ScoreFactor {
  name: string;
  score: number;
  maxScore: number;
  description: string;
}

export interface LeadInput {
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  instagram_url?: string | null;
  google_rating?: number | null;
  google_review_count?: number | null;
  audit_score?: number | null;
  business_name?: string | null;
  niche?: string | null;
  ad_activity?: string | null;
  ads_active?: boolean | null;
}

function websiteOpportunity(lead: LeadInput): { score: number; description: string } {
  if (lead.audit_score !== undefined && lead.audit_score !== null) {
    if (lead.audit_score < 40) return { score: 30, description: 'Weak website — strong revamp opportunity' };
    if (lead.audit_score < 60) return { score: 24, description: 'Below-average website — clear revamp opportunity' };
    if (lead.audit_score < 80) return { score: 14, description: 'Decent website — moderate opportunity' };
    return { score: 6, description: 'Strong website — limited revamp opportunity' };
  }
  if (lead.website) return { score: 16, description: 'Has website but not yet audited' };
  return { score: 22, description: 'No website — build opportunity' };
}

function establishedBuyer(lead: LeadInput): { score: number; description: string } {
  const reviews = lead.google_review_count;
  const rating = lead.google_rating;
  if (reviews == null && rating == null) {
    return { score: 8, description: 'No review data yet' };
  }

  let score = 0;
  const r = reviews ?? 0;
  if (r >= 100) score += 15;
  else if (r >= 40) score += 13;
  else if (r >= 20) score += 11;
  else if (r >= 10) score += 6;
  else score += 2;

  if (rating != null) {
    if (rating >= 4.5) score += 10;
    else if (rating >= 4.3) score += 8;
    else if (rating >= 4.0) score += 5;
    else if (rating >= 3.5) score += 2;
  }

  score = Math.min(25, score);
  const established = (reviews ?? 0) >= 20 && (rating ?? 0) >= 4.3;
  return {
    score,
    description: established
      ? `${reviews} reviews at ${rating}★ — established buyer`
      : `${reviews ?? 0} reviews${rating != null ? ` at ${rating}★` : ''} — still building proof`,
  };
}

function adsSignal(lead: LeadInput): { score: number; description: string } {
  const activity = (lead.ad_activity || '').toLowerCase();
  const active = lead.ads_active === true || activity === 'active' || activity === 'active_meta' || activity === 'active_google' || activity === 'active_both';
  if (active) return { score: 20, description: 'Actively running ads' };
  if (lead.ads_active === false || activity === 'none') {
    return { score: 0, description: 'Checked — no active ads found' };
  }
  return { score: 6, description: 'Ad status unknown / not checked' };
}

function contactability(lead: LeadInput): { score: number; description: string } {
  let score = 0;
  const bits: string[] = [];
  if (lead.email) { score += 8; bits.push('email'); }
  if (lead.phone) { score += 7; bits.push('phone'); }
  if (!lead.email && !lead.phone && lead.instagram_url) { score += 6; bits.push('Instagram'); }
  return {
    score: Math.min(15, score),
    description: bits.length ? `Reachable via ${bits.join(' + ')}` : 'No direct contact channel yet',
  };
}

export function calculateLeadScore(lead: LeadInput): LeadScoreResult {
  const factors: ScoreFactor[] = [];
  let total = 0;

  const website = websiteOpportunity(lead);
  factors.push({ name: 'Website Opportunity', score: website.score, maxScore: 30, description: website.description });
  total += website.score;

  const buyer = establishedBuyer(lead);
  factors.push({ name: 'Established Buyer', score: buyer.score, maxScore: 25, description: buyer.description });
  total += buyer.score;

  const ads = adsSignal(lead);
  factors.push({ name: 'Ad Activity', score: ads.score, maxScore: 20, description: ads.description });
  total += ads.score;

  const contact = contactability(lead);
  factors.push({ name: 'Contactability', score: contact.score, maxScore: 15, description: contact.description });
  total += contact.score;

  const socialScore = lead.instagram_url ? 10 : 0;
  factors.push({
    name: 'Social Presence',
    score: socialScore,
    maxScore: 10,
    description: lead.instagram_url ? 'Instagram profile found' : 'No Instagram URL stored',
  });
  total += socialScore;

  total = Math.max(0, Math.min(100, total));

  let grade: LeadScoreResult['grade'];
  if (total >= 90) grade = 'A+';
  else if (total >= 80) grade = 'A';
  else if (total >= 65) grade = 'B';
  else if (total >= 50) grade = 'C';
  else if (total >= 35) grade = 'D';
  else grade = 'F';

  let priority: LeadScoreResult['priority'];
  if (total >= 70) priority = 'hot';
  else if (total >= 45) priority = 'warm';
  else priority = 'cold';

  let recommendation: string;
  if (total >= 80) recommendation = 'High-priority lead. Reach out immediately with a personalised pitch.';
  else if (total >= 65) recommendation = 'Strong lead. Send audit report and follow up within 24 hours.';
  else if (total >= 50) recommendation = 'Decent prospect. Enrich data and run website audit before outreach.';
  else if (total >= 35) recommendation = 'Needs more data. Find email or run audit to qualify further.';
  else recommendation = 'Low priority. Focus on higher-scoring leads first.';

  return { total, grade, priority, factors, recommendation };
}
