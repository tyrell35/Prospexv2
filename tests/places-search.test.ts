import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLACES_DETAIL_FIELDS,
  PLACES_DETAILS_URL,
  PLACES_MAX_DETAILS_PER_AREA,
  PLACES_MAX_PAGES_PER_TERM,
  PLACES_MAX_RESULTS_PER_TERM,
  PLACES_MAX_UNIQUE_PER_AREA,
  PLACES_TEXT_SEARCH_URL,
  estimateDailyPlacesRequests,
  mapPlaceToLeadItem,
  redactSecrets,
  scanRunStatus,
  searchAreaWithPlaces,
  shouldMarkAreaScanned,
  textSearchPlaces,
} from '../src/lib/places-search.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function place(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    place_id: id,
    name,
    formatted_address: `${name} Street, London SW1A 1AA, UK`,
    rating: 4.6,
    user_ratings_total: 42,
    ...extra,
  };
}

describe('Places mapping', () => {
  it('maps Text Search and Details fields into the scan-areas lead item shape', () => {
    const mapped = mapPlaceToLeadItem(
      place('abc123', 'Harley Street Clinic'),
      {
        name: 'Harley Street Clinic',
        formatted_address: '10 Harley Street, London W1G 9PF, UK',
        international_phone_number: '+44 20 7946 0000',
        formatted_phone_number: '020 7946 0000',
        website: 'https://harleyclinic.example',
        url: 'https://maps.google.com/?cid=123',
        rating: 4.7,
        user_ratings_total: 88,
        address_components: [
          { long_name: 'London', short_name: 'London', types: ['locality'] },
          { long_name: 'United Kingdom', short_name: 'GB', types: ['country'] },
        ],
      },
      'UK',
    );

    assert.ok(mapped);
    assert.equal(mapped.name, 'Harley Street Clinic');
    assert.equal(mapped.full_address, '10 Harley Street, London W1G 9PF, UK');
    assert.equal(mapped.city, 'London');
    assert.equal(mapped.country, 'GB');
    assert.equal(mapped.phone, '+44 20 7946 0000');
    assert.equal(mapped.site, 'https://harleyclinic.example');
    assert.equal(mapped.website, 'https://harleyclinic.example');
    assert.equal(mapped.rating, 4.7);
    assert.equal(mapped.reviews, 88);
    assert.equal(mapped.google_maps_url, 'https://maps.google.com/?cid=123');
    assert.equal(mapped.email, null);
    assert.equal(mapped._provider, 'google_places');
  });

  it('leaves email empty even if a Places payload somehow includes one', () => {
    const mapped = mapPlaceToLeadItem(
      place('xyz', 'Skin Lab', { email: 'invented@example.com' }),
      { website: 'https://skinlab.example', email: 'invented@example.com' },
      'UK',
    );
    assert.ok(mapped);
    assert.equal(mapped.email, null);
  });

  it('builds a maps URL from place_id when Details has no url', () => {
    const mapped = mapPlaceToLeadItem(place('ChIJ999', 'Mayfair Aesthetics'), null, 'UK');
    assert.ok(mapped);
    assert.equal(mapped.google_maps_url, 'https://www.google.com/maps/place/?q=place_id:ChIJ999');
    assert.equal(mapped.phone, null);
    assert.equal(mapped.website, null);
  });
});

describe('Places cost caps', () => {
  it('requests only the Details fields needed for the lead pipeline', () => {
    const fields = PLACES_DETAIL_FIELDS.split(',');
    assert.deepEqual(fields, [
      'name',
      'formatted_address',
      'formatted_phone_number',
      'international_phone_number',
      'website',
      'url',
      'rating',
      'user_ratings_total',
      'address_component',
    ]);
    assert.equal(fields.includes('reviews'), false);
    assert.equal(fields.includes('photos'), false);
  });

  it('uses one Text Search page and ignores next_page_token', async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      return jsonResponse({
        status: 'OK',
        next_page_token: 'PAGE2',
        results: Array.from({ length: 25 }, (_, i) => place(`p${i}`, `Clinic ${i}`)),
      });
    };

    const results = await textSearchPlaces({
      query: 'aesthetic clinic Chelsea',
      apiKey: 'test-key',
      fetchImpl,
    });

    assert.equal(PLACES_MAX_PAGES_PER_TERM, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].startsWith(PLACES_TEXT_SEARCH_URL), true);
    assert.equal(calls[0].includes('pagetoken='), false);
    assert.equal(results.length, PLACES_MAX_RESULTS_PER_TERM);
  });

  it('caps unique places and Details calls per area', async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      if (url.startsWith(PLACES_TEXT_SEARCH_URL)) {
        const query = new URL(url).searchParams.get('query') || '';
        const prefix = query.includes('skin') ? 's' : query.includes('aesthetics') ? 'a' : 'c';
        return jsonResponse({
          status: 'OK',
          next_page_token: 'MORE',
          results: Array.from({ length: 20 }, (_, i) => place(`${prefix}${i}`, `${prefix}-Clinic ${i}`)),
        });
      }
      if (url.startsWith(PLACES_DETAILS_URL)) {
        const placeId = new URL(url).searchParams.get('place_id') || '';
        const fields = new URL(url).searchParams.get('fields');
        assert.equal(fields, PLACES_DETAIL_FIELDS);
        return jsonResponse({
          status: 'OK',
          result: {
            name: placeId,
            formatted_address: '1 High Street, London, UK',
            website: 'https://example.com',
            international_phone_number: '+44 20 0000 0000',
            url: `https://maps.google.com/?cid=${placeId}`,
          },
        });
      }
      throw new Error(`unexpected url ${url}`);
    };

    const { items, textSearchRequests, detailsRequests } = await searchAreaWithPlaces({
      searchTerms: [
        'aesthetic clinic Mayfair',
        'aesthetics Mayfair',
        'skin clinic Mayfair',
      ],
      apiKey: 'test-key',
      lat: 51.5,
      lng: -0.14,
      country: 'UK',
      fetchImpl,
    });

    const textCalls = calls.filter((url) => url.startsWith(PLACES_TEXT_SEARCH_URL));
    const detailCalls = calls.filter((url) => url.startsWith(PLACES_DETAILS_URL));

    assert.equal(textSearchRequests, 2);
    assert.equal(textCalls.length, 2);
    assert.equal(textCalls.every((url) => !url.includes('pagetoken=')), true);
    assert.equal(items.length, PLACES_MAX_UNIQUE_PER_AREA);
    assert.equal(detailsRequests, PLACES_MAX_DETAILS_PER_AREA);
    assert.equal(detailCalls.length, PLACES_MAX_DETAILS_PER_AREA);
    assert.equal(items.every((item) => item.email === null), true);
  });

  it('estimates a bounded daily cron request count', () => {
    const estimate = estimateDailyPlacesRequests(3, 3);
    assert.equal(estimate.textSearch, 9);
    assert.equal(estimate.details, 90);
    assert.equal(estimate.total, 99);
  });
});

describe('Places failure path', () => {
  it('throws when Text Search is denied and does not treat the area as scanned', async () => {
    const fetchImpl = async () => jsonResponse({
      status: 'REQUEST_DENIED',
      error_message: 'This API project is not authorized to use this API.',
    });

    await assert.rejects(
      () => searchAreaWithPlaces({
        searchTerms: ['aesthetic clinic Chelsea'],
        apiKey: 'test-key',
        fetchImpl,
      }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /REQUEST_DENIED/);
        assert.equal(err.message.includes('test-key'), false);
        return true;
      },
    );

    assert.equal(shouldMarkAreaScanned(true), false);
    assert.equal(shouldMarkAreaScanned(false), true);
    assert.equal(scanRunStatus(1), 'error');
    assert.equal(scanRunStatus(0), 'complete');
  });

  it('treats ZERO_RESULTS as a successful empty search', async () => {
    const fetchImpl = async (url: string) => {
      if (url.startsWith(PLACES_TEXT_SEARCH_URL)) {
        return jsonResponse({ status: 'ZERO_RESULTS', results: [] });
      }
      throw new Error('Details should not be called for zero results');
    };

    const { items, detailsRequests } = await searchAreaWithPlaces({
      searchTerms: ['aesthetic clinic Nowhere'],
      apiKey: 'test-key',
      fetchImpl,
    });

    assert.deepEqual(items, []);
    assert.equal(detailsRequests, 0);
    assert.equal(shouldMarkAreaScanned(false), true);
    assert.equal(scanRunStatus(0), 'complete');
  });

  it('redacts API keys from error text', () => {
    const leaked = 'Places Text Search HTTP 403: https://maps.googleapis.com/maps/api/place/textsearch/json?query=x&key=AIzaSyDummyKeyValue1234567890abcd';
    const redacted = redactSecrets(leaked);
    assert.equal(redacted.includes('AIzaSyDummyKeyValue1234567890abcd'), false);
    assert.match(redacted, /key=\[redacted\]/);
  });
});
