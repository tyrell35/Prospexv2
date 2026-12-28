// Google Places business search for area scans.
//
// The existing location autocomplete route calls the legacy Places API:
//   https://maps.googleapis.com/maps/api/place/autocomplete/json
//   https://maps.googleapis.com/maps/api/place/details/json
// Area scans use the same legacy API so the configured GOOGLE_PLACES_API_KEY
// is likely to work. Enable **Places API** (legacy) on that key — not only
// Places API (New).
//
// Cost caps:
//   - Text Search: 1 page (max 20 results) per search term
//   - Unique places per area: 30
//   - Place Details: only for businesses not already stored as leads, at most
//     30 per area, and only contact/identity fields Text Search does not return
//     (phone, website, maps URL, address parts). Rating and review counts come
//     from Text Search so Details does not request Atmosphere Data.

import { parseCityFromAddress } from './parse-location';

export const PLACES_TEXT_SEARCH_URL = 'https://maps.googleapis.com/maps/api/place/textsearch/json';
export const PLACES_DETAILS_URL = 'https://maps.googleapis.com/maps/api/place/details/json';

export const PLACES_MAX_PAGES_PER_TERM = 1;
export const PLACES_MAX_RESULTS_PER_TERM = 20;
export const PLACES_MAX_UNIQUE_PER_AREA = 30;
export const PLACES_MAX_DETAILS_PER_AREA = 30;
export const PLACES_SEARCH_RADIUS_METERS = 5000;
export const PLACES_REQUEST_TIMEOUT_MS = 10_000;
export const SCAN_AREAS_DEFAULT_COUNT = 3;
export const SCAN_AREAS_MAX_COUNT = 5;

/** Contact fields only. Rating and user_ratings_total stay on Text Search to avoid Atmosphere billing. */
export const PLACES_DETAIL_FIELDS = [
  'name',
  'formatted_address',
  'formatted_phone_number',
  'international_phone_number',
  'website',
  'url',
  'address_components',
].join(',');

const SUCCESS_STATUSES = new Set(['OK', 'ZERO_RESULTS']);
const DETAILS_OK_STATUSES = new Set(['OK', 'ZERO_RESULTS', 'NOT_FOUND']);

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface PlacesSearchOptions {
  query: string;
  apiKey: string;
  lat?: number | null;
  lng?: number | null;
  fetchImpl?: FetchLike;
}

export interface PlacesAreaSearchOptions {
  searchTerms: string[];
  apiKey: string;
  lat?: number | null;
  lng?: number | null;
  country?: string | null;
  fetchImpl?: FetchLike;
  existingBusinessNames?: Iterable<string>;
  isExistingLead?: (businessName: string) => boolean | Promise<boolean>;
}

export interface PlacesLeadItem {
  name: string;
  full_address: string | null;
  city: string | null;
  country: string | null;
  phone: string | null;
  email: null;
  site: string | null;
  website: string | null;
  rating: number | null;
  reviews: number | null;
  google_maps_url: string | null;
  social_links: string[];
  place_id: string | null;
  _provider: 'google_places';
}

export class PlacesSearchError extends Error {
  readonly status: string | null;
  readonly httpStatus: number | null;

  constructor(message: string, opts?: { status?: string | null; httpStatus?: number | null }) {
    super(message);
    this.name = 'PlacesSearchError';
    this.status = opts?.status ?? null;
    this.httpStatus = opts?.httpStatus ?? null;
  }
}

export function redactSecrets(text: string): string {
  return text
    .replace(/([?&](?:key|token)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]');
}

export function clampScanCount(raw: string | null | undefined): number {
  const parsed = parseInt(raw || String(SCAN_AREAS_DEFAULT_COUNT), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return SCAN_AREAS_DEFAULT_COUNT;
  return Math.min(parsed, SCAN_AREAS_MAX_COUNT);
}

export function normalizeBusinessName(name: string): string {
  return name.toLowerCase().trim();
}

function timeoutFetch(fetchImpl: FetchLike): FetchLike {
  return (input, init) => fetchImpl(input, {
    ...init,
    signal: init?.signal ?? AbortSignal.timeout(PLACES_REQUEST_TIMEOUT_MS),
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function countryFromComponents(components: unknown): string | null {
  if (!Array.isArray(components)) return null;
  for (const raw of components) {
    const component = asRecord(raw);
    if (!component) continue;
    const types = Array.isArray(component.types) ? component.types : [];
    if (types.includes('country')) {
      return asString(component.short_name) || asString(component.long_name);
    }
  }
  return null;
}

function cityFromComponents(components: unknown): string | null {
  if (!Array.isArray(components)) return null;
  const records = components.map(asRecord).filter((c): c is Record<string, unknown> => !!c);
  const find = (type: string) => records.find((c) => Array.isArray(c.types) && c.types.includes(type));
  const locality = find('locality') || find('postal_town') || find('sublocality') || find('neighborhood');
  return locality ? asString(locality.long_name) : null;
}

export function mapsUrlForPlace(placeId: string | null, fallbackUrl?: string | null): string | null {
  if (fallbackUrl) return fallbackUrl;
  if (!placeId) return null;
  return `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`;
}

/**
 * Map a Places Text Search and/or Details payload into the Outscraper-like
 * item shape that scan-areas `parseResult` already understands.
 * Email is always null — Places does not provide emails.
 */
export function mapPlaceToLeadItem(
  place: Record<string, unknown>,
  details: Record<string, unknown> | null = null,
  fallbackCountry: string | null = null,
): PlacesLeadItem | null {
  const merged = { ...place, ...(details || {}) };
  const name = asString(merged.name);
  if (!name) return null;

  const placeId = asString(merged.place_id) || asString(place.place_id);
  const address = asString(merged.formatted_address) || asString(merged.vicinity);
  const components = merged.address_components;
  const city = cityFromComponents(components) || parseCityFromAddress(address, null);
  const country = countryFromComponents(components) || fallbackCountry;
  const phone = asString(merged.international_phone_number) || asString(merged.formatted_phone_number);
  const website = asString(merged.website);

  return {
    name,
    full_address: address,
    city,
    country,
    phone,
    email: null,
    site: website,
    website,
    rating: asNumber(merged.rating),
    reviews: asNumber(merged.user_ratings_total),
    google_maps_url: mapsUrlForPlace(placeId, asString(merged.url)),
    social_links: [],
    place_id: placeId,
    _provider: 'google_places',
  };
}

function placesUrl(base: string, params: Record<string, string>): string {
  const search = new URLSearchParams(params);
  return `${base}?${search.toString()}`;
}

async function readPlacesJson(
  url: string,
  fetchImpl: FetchLike,
  label: string,
  okStatuses: Set<string> = SUCCESS_STATUSES,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await timeoutFetch(fetchImpl)(url);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new PlacesSearchError(`${label} request failed: ${redactSecrets(msg)}`);
  }

  const rawText = await response.text().catch(() => '');
  if (!response.ok) {
    throw new PlacesSearchError(
      `${label} HTTP ${response.status}: ${redactSecrets(rawText).slice(0, 300)}`,
      { httpStatus: response.status },
    );
  }

  let parsed: unknown;
  try {
    parsed = rawText ? JSON.parse(rawText) : {};
  } catch {
    throw new PlacesSearchError(`${label} returned invalid JSON`);
  }

  const data = asRecord(parsed);
  if (!data) throw new PlacesSearchError(`${label} returned an unexpected payload`);

  const status = asString(data.status) || 'UNKNOWN_ERROR';
  if (!okStatuses.has(status)) {
    const detail = asString(data.error_message);
    throw new PlacesSearchError(
      `${label} status ${status}${detail ? `: ${redactSecrets(detail)}` : ''}`,
      { status, httpStatus: response.status },
    );
  }

  return data;
}

export async function textSearchPlaces(opts: PlacesSearchOptions): Promise<Record<string, unknown>[]> {
  if (!opts.apiKey) {
    throw new PlacesSearchError('GOOGLE_PLACES_API_KEY is not configured');
  }

  const fetchImpl = opts.fetchImpl || fetch;
  const collected: Record<string, unknown>[] = [];
  let pageToken: string | null = null;

  for (let page = 0; page < PLACES_MAX_PAGES_PER_TERM; page += 1) {
    const params: Record<string, string> = {
      query: opts.query,
      key: opts.apiKey,
      language: 'en',
    };
    if (opts.lat != null && opts.lng != null) {
      params.location = `${opts.lat},${opts.lng}`;
      params.radius = String(PLACES_SEARCH_RADIUS_METERS);
    }
    if (pageToken) params.pagetoken = pageToken;

    const data = await readPlacesJson(
      placesUrl(PLACES_TEXT_SEARCH_URL, params),
      fetchImpl,
      'Places Text Search',
    );

    const results = Array.isArray(data.results) ? data.results : [];
    for (const raw of results) {
      const place = asRecord(raw);
      if (place) collected.push(place);
      if (collected.length >= PLACES_MAX_RESULTS_PER_TERM) break;
    }

    pageToken = asString(data.next_page_token);
    if (!pageToken || collected.length >= PLACES_MAX_RESULTS_PER_TERM) break;
  }

  return collected.slice(0, PLACES_MAX_RESULTS_PER_TERM);
}

export async function fetchPlaceDetails(
  placeId: string,
  apiKey: string,
  fetchImpl: FetchLike = fetch,
): Promise<Record<string, unknown> | null> {
  const data = await readPlacesJson(
    placesUrl(PLACES_DETAILS_URL, {
      place_id: placeId,
      key: apiKey,
      language: 'en',
      fields: PLACES_DETAIL_FIELDS,
    }),
    fetchImpl,
    'Place Details',
    DETAILS_OK_STATUSES,
  );
  if (asString(data.status) === 'NOT_FOUND') return null;
  return asRecord(data.result);
}

export async function searchAreaWithPlaces(opts: PlacesAreaSearchOptions): Promise<{
  items: PlacesLeadItem[];
  textSearchRequests: number;
  detailsRequests: number;
}> {
  if (!opts.apiKey) {
    throw new PlacesSearchError('GOOGLE_PLACES_API_KEY is not configured');
  }

  const fetchImpl = opts.fetchImpl || fetch;
  const unique = new Map<string, Record<string, unknown>>();
  const existingNames = new Set(
    Array.from(opts.existingBusinessNames || []).map((name) => normalizeBusinessName(name)).filter(Boolean),
  );
  let textSearchRequests = 0;

  for (const term of opts.searchTerms) {
    const query = term.trim();
    if (!query) continue;
    textSearchRequests += 1;
    const results = await textSearchPlaces({
      query,
      apiKey: opts.apiKey,
      lat: opts.lat,
      lng: opts.lng,
      fetchImpl,
    });

    for (const place of results) {
      const placeId = asString(place.place_id) || asString(place.name);
      if (!placeId || unique.has(placeId)) continue;
      unique.set(placeId, place);
      if (unique.size >= PLACES_MAX_UNIQUE_PER_AREA) break;
    }
    if (unique.size >= PLACES_MAX_UNIQUE_PER_AREA) break;
  }

  const places = Array.from(unique.values()).slice(0, PLACES_MAX_UNIQUE_PER_AREA);
  const items: PlacesLeadItem[] = [];
  let detailsRequests = 0;

  for (const place of places) {
    const preview = mapPlaceToLeadItem(place, null, opts.country || null);
    if (!preview) continue;

    // Existing leads are skipped by the same case-insensitive business_name
    // match used later in scan-areas, so they do not incur a Details charge.
    const alreadyStored = existingNames.has(normalizeBusinessName(preview.name))
      || (opts.isExistingLead ? await opts.isExistingLead(preview.name) : false);
    if (alreadyStored) {
      items.push(preview);
      continue;
    }

    const placeId = asString(place.place_id);
    if (!placeId) {
      throw new PlacesSearchError(`Place Details unavailable for "${preview.name}"`);
    }
    if (detailsRequests >= PLACES_MAX_DETAILS_PER_AREA) break;

    detailsRequests += 1;
    let details: Record<string, unknown> | null;
    try {
      details = await fetchPlaceDetails(placeId, opts.apiKey, fetchImpl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw err instanceof PlacesSearchError
        ? err
        : new PlacesSearchError(`Place Details failed: ${redactSecrets(msg)}`);
    }

    if (!details) {
      throw new PlacesSearchError(`Place Details returned no result for "${preview.name}"`);
    }

    const mapped = mapPlaceToLeadItem(place, details, opts.country || null);
    if (mapped) items.push(mapped);
  }

  return { items, textSearchRequests, detailsRequests };
}

export function shouldMarkAreaScanned(searchFailed: boolean): boolean {
  return !searchFailed;
}

export function scanRunStatus(failedAreaCount: number): 'complete' | 'error' {
  return failedAreaCount > 0 ? 'error' : 'complete';
}

/** Worst-case Places HTTP calls for the daily cron (`count=3`, 3 terms/area). */
export function estimateDailyPlacesRequests(areaCount = 3, termsPerArea = 3): {
  textSearch: number;
  details: number;
  total: number;
} {
  const textSearch = areaCount * termsPerArea * PLACES_MAX_PAGES_PER_TERM;
  const details = areaCount * PLACES_MAX_DETAILS_PER_AREA;
  return { textSearch, details, total: textSearch + details };
}
