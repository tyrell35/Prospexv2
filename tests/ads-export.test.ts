import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractFbPageIdFromUrl, facebookSlugFromUrl, pageNamesMatch, pickFacebookPageFromHtml } from '../src/lib/facebook-page.ts';
import { adActivityFromMetaStatus, carryAdHistory, summariseAds } from '../src/lib/meta-ads.ts';
import { metaCountryCode } from '../src/lib/country.ts';
import {
  WEBREVAMP_CSV_HEADERS,
  buildWebRevampCsv,
  isAdRunningWeakWebsite,
} from '../src/lib/webrevamp-export.ts';

describe('Facebook page ID resolution', () => {
  it('reads numeric IDs from stored Facebook URLs', () => {
    assert.equal(extractFbPageIdFromUrl('https://www.facebook.com/123456789012'), '123456789012');
    assert.equal(extractFbPageIdFromUrl('https://facebook.com/profile.php?id=998877665544'), '998877665544');
    assert.equal(extractFbPageIdFromUrl('https://www.facebook.com/pages/Harley-Dental/112233445566'), '112233445566');
    assert.equal(extractFbPageIdFromUrl('https://www.facebook.com/harleydental'), null);
    assert.equal(extractFbPageIdFromUrl('https://www.facebook.com/profile.php?id=123456789012'), '123456789012');
    assert.equal(extractFbPageIdFromUrl('https://www.facebook.com/tr?id=123456789012'), null);
    assert.equal(extractFbPageIdFromUrl('https://www.facebook.com/ClinicName)'), null);
    assert.equal(facebookSlugFromUrl('https://www.facebook.com/pg/ClinicName'), 'ClinicName');
    assert.equal(facebookSlugFromUrl('facebook.com/ClinicName)'), 'ClinicName');
  });

  it('ignores pixel IDs, trailing punctuation, and pg prefixes when picking a page', () => {
    const pixelThenPage = pickFacebookPageFromHtml(
      'pixel https://www.facebook.com/tr?id=123456789012 then https://www.facebook.com/HarleyDentalClinic',
    );
    assert.equal(pixelThenPage.fb_page_id, null);
    assert.equal(pixelThenPage.fb_page_url, 'https://facebook.com/HarleyDentalClinic');

    const punctuated = pickFacebookPageFromHtml('Visit facebook.com/ClinicName) or https://www.facebook.com/ClinicName');
    assert.equal(punctuated.fb_page_url, 'https://facebook.com/ClinicName');

    const pg = pickFacebookPageFromHtml('https://www.facebook.com/pg/ClinicName');
    assert.equal(pg.fb_page_url, 'https://facebook.com/ClinicName');
  });
});

describe('ad history carry-forward', () => {
  it('keeps history unless the Facebook page ID actually changed', () => {
    assert.deepEqual(
      carryAdHistory({
        previousPageId: '111111111111',
        nextPageId: '111111111111',
        previousDate: '2020-01-01',
        previousCount: 12,
      }),
      { first_ever_ad_date: '2020-01-01', total_ads_all_time: 12 },
    );
    assert.deepEqual(
      carryAdHistory({
        previousPageId: '111111111111',
        nextPageId: '222222222222',
        previousDate: '2020-01-01',
        previousCount: 12,
      }),
      { first_ever_ad_date: null, total_ads_all_time: null },
    );
    assert.deepEqual(
      carryAdHistory({
        previousPageId: '111111111111',
        nextPageId: null,
        previousDate: '2020-01-01',
        previousCount: 12,
      }),
      { first_ever_ad_date: '2020-01-01', total_ads_all_time: 12 },
    );
    assert.deepEqual(
      carryAdHistory({
        previousPageId: null,
        nextPageId: '111111111111',
        previousDate: '2020-01-01',
        previousCount: 12,
      }),
      { first_ever_ad_date: '2020-01-01', total_ads_all_time: 12 },
    );
  });
});

describe('Meta country codes', () => {
  it('never sends an unmapped country label to Meta', () => {
    assert.equal(metaCountryCode('United Kingdom'), 'GB');
    assert.equal(metaCountryCode('Deutschland'), 'GB');
    assert.equal(metaCountryCode('US'), 'US');
  });
});

describe('page-name verified Meta fallback', () => {
  it('accepts a normalised page_name match and rejects unrelated keyword hits', () => {
    assert.equal(pageNamesMatch('Harley Dental Ltd', 'Harley Dental'), true);
    assert.equal(pageNamesMatch('Harley Dental', 'Unrelated Aesthetics Clinic'), false);
    assert.equal(pageNamesMatch('Harley Dental', 'Dental Marketing Agency'), false);
  });
});

describe('ad history summary', () => {
  it('does not invent first_ever_ad_date when history was not loaded', () => {
    const summary = summariseAds(
      [{ page_id: '123456789012', ad_delivery_start_time: '2026-01-01T00:00:00+0000' }],
      null,
      '123456789012',
    );
    assert.equal(summary.ads_active, true);
    assert.equal(summary.first_ever_ad_date, null);
    assert.equal(summary.total_ads_all_time, null);
  });
});

describe('failed Meta calls stay unknown', () => {
  it('never maps a missing token or failed call to not running', () => {
    assert.equal(adActivityFromMetaStatus('missing_token', false), 'not_checked');
    assert.equal(adActivityFromMetaStatus('error', false), 'unknown');
    assert.equal(adActivityFromMetaStatus('rate_limited', false), 'unknown');
    assert.equal(adActivityFromMetaStatus('ok', false), 'none');
    assert.equal(adActivityFromMetaStatus('ok', true), 'active');
  });
});

describe('WebRevamp Pro CSV export', () => {
  const lead = {
    business_name: 'Harley Dental',
    niche: 'Cosmetic Dentist',
    city: 'London',
    website: 'https://harleydental.example',
    instagram_url: 'https://instagram.com/harleydental',
    phone: '02070000000',
    email: 'hello@harleydental.example',
    google_rating: 4.7,
    google_review_count: 92,
    audit_score: 36,
    audit_data: {
      ssl_check: true,
      mobile_score: 28,
      speed_score: 41,
      has_booking: false,
      has_click_to_call: true,
    },
    ads_active: true,
    ad_activity: 'active',
    ad_count: 4,
    ad_days_running: 80,
    library_url: 'https://facebook.com/ads/library/?id=1',
  };

  it('outputs the exact WebRevamp Pro import columns', () => {
    const csv = buildWebRevampCsv([lead]);
    const [header, row] = csv.split('\n');
    assert.equal(header, WEBREVAMP_CSV_HEADERS.join(','));
    assert.equal(
      header,
      'Business Name,Niche,City,Website URL,Instagram or Facebook URL,Phone,Email or Contact URL,Google Rating,Review Count,Active Ads Proof,Top 2 Website Flaws',
    );
    assert.match(row, /Harley Dental/);
    assert.match(row, /4 active ads/);
    assert.match(row, /Weak mobile PageSpeed/);
    assert.match(row, /Slow desktop speed/);
  });

  it('filters to ad-running weak-website leads', () => {
    assert.equal(isAdRunningWeakWebsite(lead), true);
    const csv = buildWebRevampCsv([
      lead,
      { ...lead, business_name: 'Strong Site', audit_score: 88, ads_active: true },
      { ...lead, business_name: 'No Ads', ads_active: false, ad_activity: 'none' },
    ], { adRunningWeakWebsiteOnly: true });
    assert.equal(csv.split('\n').length, 2);
    assert.match(csv, /Harley Dental/);
    assert.doesNotMatch(csv, /Strong Site/);
    assert.doesNotMatch(csv, /No Ads/);
  });
});
