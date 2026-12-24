/**
 * Real Google Maps Platform Integration (Backend Service).
 * Uses:
 *   - Google Maps JavaScript API (browser key via /api/maps/config)
 *   - Google Places API (New) Text Search (server proxy)
 *   - Google Geocoding API (reverse geocode lat/lng -> structured address)
 *   - Google Routes API v2 (computeRoutes -> distance, ETA, encoded polyline)
 *
 * Security & Honesty:
 *   - Never hardcodes API keys.
 *   - Never exposes GOOGLE_MAPS_SERVER_KEY to the frontend.
 *   - Never fabricates fake GPS coordinates, fake addresses, or fake routes.
 */

export interface ParsedGeocodeAddress {
  fullAddress: string;
  houseNo: string;
  street: string;
  area: string;
  city: string;
  state: string;
  postalCode: string;
  landmark: string;
  lat: number;
  lng: number;
}

export function getMapsServerKey(): string | null {
  const key = (process.env.GOOGLE_MAPS_SERVER_KEY || process.env.GOOGLE_MAPS_API_KEY || "").trim();
  return key || null;
}

export function getMapsBrowserKey(): string | null {
  const key = (process.env.GOOGLE_MAPS_BROWSER_KEY || process.env.GOOGLE_MAPS_API_KEY || "").trim();
  return key || null;
}

export function getMapsClientConfig() {
  const browserKey = getMapsBrowserKey();
  const hasServerKey = Boolean(getMapsServerKey());
  return {
    configured: Boolean(browserKey),
    browserKey: browserKey ?? null,
    serverConfigured: hasServerKey,
    apis: {
      mapsJs: Boolean(browserKey),
      places: Boolean(browserKey) || hasServerKey,
      geocoding: hasServerKey,
      routes: hasServerKey,
    },
    missingMessage: browserKey
      ? null
      : "Set GOOGLE_MAPS_API_KEY (or GOOGLE_MAPS_BROWSER_KEY + GOOGLE_MAPS_SERVER_KEY) in .env and restart to enable live Google Maps, Places Autocomplete, Reverse Geocoding & Routes.",
  };
}

function getComponent(components: any[], types: string[]): string {
  if (!Array.isArray(components)) return "";
  for (const type of types) {
    const found = components.find((c) => Array.isArray(c.types) && c.types.includes(type));
    if (found?.long_name) return String(found.long_name);
  }
  return "";
}

/**
 * Calls the real Google Geocoding API to turn GPS (lat, lng) into structured Indian address fields.
 */
export async function reverseGeocodeCoords(lat: number, lng: number): Promise<{
  ok: boolean;
  configured: boolean;
  address?: ParsedGeocodeAddress;
  error?: string;
}> {
  const key = getMapsServerKey();
  if (!key) {
    return {
      ok: false,
      configured: false,
      error: "Google Geocoding API key is not configured on the server.",
    };
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { ok: false, configured: true, error: "Invalid GPS coordinates." };
  }

  const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${encodeURIComponent(`${lat},${lng}`)}&key=${encodeURIComponent(key)}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!resp.ok) {
    return { ok: false, configured: true, error: `Google Geocoding API returned HTTP ${resp.status}.` };
  }
  const data: any = await resp.json();
  if (data.status !== "OK" || !data.results?.length) {
    return {
      ok: false,
      configured: true,
      error: data.error_message || `Geocoding failed (${data.status || "ZERO_RESULTS"}).`,
    };
  }

  const first = data.results[0];
  const comps = first.address_components || [];
  const houseNo = getComponent(comps, ["street_number", "subpremise", "premise"]);
  const street = getComponent(comps, ["route", "neighborhood"]);
  const area = getComponent(comps, ["sublocality_level_1", "sublocality", "neighborhood"]);
  const city = getComponent(comps, ["locality", "administrative_area_level_2"]);
  const state = getComponent(comps, ["administrative_area_level_1"]);
  const postalCode = getComponent(comps, ["postal_code"]).replace(/\D/g, "").slice(0, 6);
  const landmark = getComponent(comps, ["point_of_interest", "establishment", "sublocality_level_2"]);

  return {
    ok: true,
    configured: true,
    address: {
      fullAddress: String(first.formatted_address || ""),
      houseNo,
      street,
      area,
      city,
      state,
      postalCode,
      landmark,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
    },
  };
}

/**
 * Calls the real Google Places API (New) Text Search for address search fallback / server lookup.
 */
export async function searchGooglePlaces(query: string): Promise<{
  ok: boolean;
  configured: boolean;
  results: Array<{ name: string; fullAddress: string; lat: number; lng: number }>;
  error?: string;
}> {
  const key = getMapsServerKey();
  if (!key) {
    return {
      ok: false,
      configured: false,
      results: [],
      error: "Google Places API key is not configured on the server.",
    };
  }

  const resp = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.location",
    },
    signal: AbortSignal.timeout(8_000),
    body: JSON.stringify({
      textQuery: query.trim().slice(0, 180),
      regionCode: "IN",
      maxResultCount: 5,
    }),
  });
  if (!resp.ok) {
    return { ok: false, configured: true, results: [], error: `Google Places API returned HTTP ${resp.status}.` };
  }
  const data: any = await resp.json();
  const results = (data.places || []).map((p: any) => ({
    name: String(p.displayName?.text || ""),
    fullAddress: String(p.formattedAddress || ""),
    lat: Number(p.location?.latitude ?? 0),
    lng: Number(p.location?.longitude ?? 0),
  })).filter((r: any) => Number.isFinite(r.lat) && Number.isFinite(r.lng) && r.lat !== 0);

  return { ok: true, configured: true, results };
}

/**
 * Calls the real Google Routes API v2 to calculate driving distance, ETA, and encoded polyline
 * from the delivery agent's live GPS coordinate to the customer's confirmed delivery location.
 */
export async function computeGoogleRoute(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number
): Promise<{
  ok: boolean;
  configured: boolean;
  distanceMeters?: number;
  distanceKm?: number;
  durationSec?: number;
  etaMin?: number;
  encodedPolyline?: string;
  error?: string;
}> {
  const key = getMapsServerKey();
  if (!key) {
    return {
      ok: false,
      configured: false,
      error: "Google Routes API key is not configured on the server.",
    };
  }

  const resp = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline",
    },
    signal: AbortSignal.timeout(8_000),
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: originLat, longitude: originLng } } },
      destination: { location: { latLng: { latitude: destLat, longitude: destLng } } },
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
    }),
  });
  if (!resp.ok) {
    return { ok: false, configured: true, error: `Google Routes API returned HTTP ${resp.status}.` };
  }
  const data: any = await resp.json();
  const route = data.routes?.[0];
  if (!route) {
    return { ok: false, configured: true, error: "No drivable route found between agent and destination." };
  }
  const distanceMeters = Number(route.distanceMeters ?? 0);
  const durationSec = Number(String(route.duration || "0s").replace("s", "")) || 0;
  return {
    ok: true,
    configured: true,
    distanceMeters,
    distanceKm: Number((distanceMeters / 1000).toFixed(2)),
    durationSec,
    etaMin: Math.max(1, Math.ceil(durationSec / 60)),
    encodedPolyline: String(route.polyline?.encodedPolyline || ""),
  };
}
