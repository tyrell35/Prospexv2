import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calculateLeadScore } from '../src/lib/scoring.ts';
import { computeHuntScore, establishmentIndex } from '../src/lib/hunt-scoring-core.ts';
import { isUKCountry } from '../src/lib/country.ts';
import { calculateAuditScore, pagespeedScoreFromPayload } from '../src/lib/audit-score.ts';
import { resolveLeadNiche } from '../src/lib/niche-label.ts';

describe('lead scoring', () => {
  it('ranks established ad-running weak-website buyers above thin-review leads', () => {
    const strong = calculateLeadScore({
      business_name: 'Harley Street Dental',
      niche: 'dentist',
      email: 'hello@example.com',
      phone: '02070000000',
      website: 'https://example.com',
      instagram_url: 'https://instagram.com/example',
      google_rating: 4.6,
      google_review_count: 86,
      audit_score: 38,
      ads_active: true,
      ad_activity: 'active',
    });
    const weak = calculateLeadScore({
      business_name: 'New Smile Studio',
      niche: 'dentist',
      email: 'hello@example.com',
      phone: '02070000000',
      website: 'https://example.com',
      instagram_url: 'https://instagram.com/example',
      google_rating: 4.6,
      google_review_count: 6,
      audit_score: 38,
      ads_active: false,
      ad_activity: 'none',
    });
    assert.ok(strong.total > weak.total, `${strong.total} should beat ${weak.total}`);
    assert.ok(strong.total >= 80, `A/A+ should be reachable, got ${strong.total}`);
    assert.ok(strong.grade === 'A' || strong.grade === 'A+');
  });

  it('scores 20+ reviews higher than fewer than 10 reviews', () => {
    const established = calculateLeadScore({
      google_review_count: 24,
      google_rating: 4.4,
      website: 'https://example.com',
    });
    const thin = calculateLeadScore({
      google_review_count: 6,
      google_rating: 4.4,
      website: 'https://example.com',
    });
    assert.ok(established.total > thin.total);
  });

  it('does not triple-count email, phone, and website', () => {
    const scored = calculateLeadScore({
      email: 'a@b.com',
      phone: '123',
      website: 'https://example.com',
      business_name: 'Clinic',
    });
    const contact = scored.factors.find(f => f.name === 'Contactability');
    assert.ok(contact);
    assert.ok(contact!.score <= 15);
    assert.equal(scored.factors.some(f => f.name === 'Data Completeness'), false);
  });
});

describe('hunt scoring', () => {
  const establishedWeakAds = {
    country: 'UK',
    website: 'https://harleydental.example',
    niche: 'Cosmetic Dentist',
    business_name: 'Harley Dental',
    audit_score: 36,
    google_rating: 4.7,
    google_review_count: 92,
    ads_active: true,
    ads_checked: true,
    ad_count: 4,
    ad_days_running: 80,
    first_ever_ad_date: '2024-01-01',
    tier_a_count: 0,
    tier_b_count: 0,
  };

  it('ranks ad-running weak-site established buyers at the top', () => {
    const top = computeHuntScore(establishedWeakAds);
    const noAdsStrongSite = computeHuntScore({
      ...establishedWeakAds,
      audit_score: 92,
      ads_active: false,
      ad_count: 0,
      ad_days_running: null,
    });
    assert.ok(top.total_score > noAdsStrongSite.total_score);
    assert.ok(top.ad_score > 0);
    assert.ok(top.website_score >= 32);
  });

  it('does not disqualify dentists for lacking Tier A aesthetic devices', () => {
    const dentist = computeHuntScore(establishedWeakAds);
    assert.notEqual(dentist.band, 'disqualified');
    assert.equal(dentist.device_score, 0);
    assert.ok(dentist.total_score >= 75);
  });

  it('lets strong UK clinics reach Warm or Hot without Companies House', () => {
    const scored = computeHuntScore({
      ...establishedWeakAds,
      incorporation_date: null,
      country: 'England',
    });
    assert.ok(scored.establishment_index >= 30, `est idx ${scored.establishment_index}`);
    assert.ok(scored.band === 'warm' || scored.band === 'hot', `band ${scored.band}`);
  });

  it('does not apply a -30 penalty when a site fetch fails', () => {
    const failed = computeHuntScore({ ...establishedWeakAds, fetch_ok: false });
    const ok = computeHuntScore({ ...establishedWeakAds, fetch_ok: true });
    assert.equal(failed.penalty, ok.penalty);
    assert.equal(failed.total_score, ok.total_score);
  });

  it('does not treat missing ad history as zero when active ads are confirmed', () => {
    const idx = establishmentIndex({
      isUK: true,
      first_ever_ad_date: null,
      ads_checked: true,
      ads_active: true,
      incorporation_date: null,
      domain_created: null,
      google_review_count: 120,
      multi_location: false,
    });
    assert.ok(idx >= 30, `active ads without history should not zero the UK index, got ${idx}`);
  });

  it('re-normalises UK establishment weights when ads and Companies House are unchecked', () => {
    const idx = establishmentIndex({
      isUK: true,
      first_ever_ad_date: null,
      ads_checked: false,
      incorporation_date: null,
      domain_created: null,
      google_review_count: 120,
      multi_location: false,
    });
    assert.ok(idx >= 30, `reviews-only UK index should clear the Cold cap, got ${idx}`);
  });
});

describe('UK country detection', () => {
  for (const value of ['UK', 'GB', 'United Kingdom', 'England', 'Scotland', 'Wales', 'Northern Ireland', 'uk', 'gb']) {
    it(`recognises ${value}`, () => {
      assert.equal(isUKCountry(value), true);
    });
  }
  it('does not treat Ireland as UK', () => {
    assert.equal(isUKCountry('Ireland'), false);
  });
  it('does not treat New England or New South Wales as UK', () => {
    assert.equal(isUKCountry('New England'), false);
    assert.equal(isUKCountry('New South Wales'), false);
  });
});

describe('audit failure handling', () => {
  it('returns null PageSpeed when the payload has no lighthouse score', () => {
    assert.equal(pagespeedScoreFromPayload({}), null);
    assert.equal(pagespeedScoreFromPayload(null), null);
  });

  it('does not treat a failed crawl as a 65-point wipeout', () => {
    const failedCrawl = calculateAuditScore({
      ssl_check: true,
      mobile_score: null,
      speed_score: null,
      has_social_media: null,
      has_click_to_call: null,
      has_video: null,
      has_chatbot: null,
      has_booking: null,
      has_meta_description: null,
      has_h1: null,
      has_analytics: null,
      has_schema: null,
    });
    assert.equal(failedCrawl, 100);
    assert.notEqual(failedCrawl, 35);
  });

  it('returns null when nothing was measured', () => {
    assert.equal(calculateAuditScore({}), null);
  });
});

describe('deep audit niche', () => {
  it('uses the lead niche instead of defaulting dentists to med spa', () => {
    assert.equal(resolveLeadNiche({ niche: 'Cosmetic Dentist', business_name: 'Smile Co' }), 'Cosmetic Dentist');
    assert.equal(resolveLeadNiche({ niche: null, business_name: 'Camden Dental Studio' }), 'dentist');
  });
});
