const axios = require('axios');
const VTM_LIVE_CONFIG = require('../../config/vtmLive.config');
const { PlacesProvider } = require('./placesProvider.interface');
const { sanitizeErrorMessage } = require('../../utils/redactCoordinates');

const CATEGORY_OSM_CLAUSES = {
  food: [
    '["amenity"~"^(restaurant|cafe|fast_food|food_court|ice_cream|bakery)$"]',
    '["shop"~"^(bakery|confectionery)$"]',
  ],
  atm: [
    '["amenity"~"^(atm|bank)$"]',
  ],
  fuel: [
    '["amenity"="fuel"]',
  ],
  toilet: [
    '["amenity"="toilets"]',
  ],
  pharmacy: [
    '["amenity"~"^(pharmacy|doctors)$"]',
    '["shop"="chemist"]',
  ],
  hospital: [
    '["amenity"~"^(hospital|clinic)$"]',
    '["healthcare"~"^(hospital|clinic)$"]',
  ],
  activity: [
    '["tourism"~"^(theme_park|zoo|aquarium|gallery)$"]',
    '["leisure"~"^(park|water_park|sports_centre|nature_reserve)$"]',
    '["sport"]',
  ],
  spot: [
    '["tourism"~"^(attraction|viewpoint|museum|artwork|monument)$"]',
    '["historic"]',
    '["natural"~"^(waterfall|peak|cave_entrance)$"]',
  ],
};

const OVERPASS_STOPWORDS = new Set([
  'or', 'and', 'the', 'for', 'with', 'near', 'best', 'good', 'local',
  'famous', 'popular', 'place', 'places', 'spot', 'spots', 'food', 'eat',
  'public', 'nearest', 'closest', 'open', 'now', 'under', 'cheap',
]);

function sanitizeOverpassRegexToken(query) {
  if (!query || typeof query !== 'string') return '';
  const cleaned = query
    .replace(/[^a-zA-Z0-9\s\-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !OVERPASS_STOPWORDS.has(w.toLowerCase()))
    .join(' ')
    .slice(0, 40);
  return cleaned;
}

function buildOverpassQuery({ category, query, lat, lng, radiusMeters, timeoutSec }) {
  const cat = String(category || 'spot').toLowerCase();
  const baseClauses = CATEGORY_OSM_CLAUSES[cat] || CATEGORY_OSM_CLAUSES.spot;
  const radius = Math.max(200, Math.min(25000, Math.round(radiusMeters || 2000)));
  const token = sanitizeOverpassRegexToken(query);
  const lines = [];

  for (const clause of baseClauses) {
    lines.push(`  nw(around:${radius},${lat},${lng})${clause};`);
  }

  // Indexed keyword match when user specifies a cuisine or specific sub-type (e.g., "biryani", "chai")
  if (token && token.length >= 3) {
    const safeToken = token.replace(/\s+/g, '|');
    if (cat === 'food') {
      lines.push(`  nw(around:${radius},${lat},${lng})["amenity"]["name"~"${safeToken}",i];`);
      lines.push(`  nw(around:${radius},${lat},${lng})["cuisine"~"${safeToken}",i];`);
    } else {
      lines.push(`  nw(around:${radius},${lat},${lng})["name"~"${safeToken}",i]["tourism"~"."];`);
    }
  }

  return `[out:json][timeout:${timeoutSec}];\n(\n${lines.join('\n')}\n);\nout center tags 60;`;
}

function normalizeOsmElement(el, category) {
  const tags = el?.tags || {};
  const lat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
  const lng = typeof el.lon === 'number' ? el.lon : el.center?.lon;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;

  const fallbackTypeName =
    tags.amenity || tags.tourism || tags.healthcare || tags.historic || tags.shop || tags.leisure || category;
  const name = tags.name || tags['name:en'] || (tags.operator ? `${tags.operator} (${fallbackTypeName})` : null);
  if (!name) return null;

  const addressParts = [
    tags['addr:full'],
    tags['addr:housenumber'] && tags['addr:street'] ? `${tags['addr:housenumber']} ${tags['addr:street']}` : tags['addr:street'],
    tags['addr:suburb'] || tags['addr:neighbourhood'],
    tags['addr:city'],
  ].filter(Boolean);

  // Extract explicit diet flags only when OSM actually tags them — never infer!
  const dietTags = {};
  for (const key of ['diet:vegetarian', 'diet:vegan', 'diet:halal', 'diet:jain', 'diet:non_vegetarian']) {
    if (tags[key]) dietTags[key] = String(tags[key]).toLowerCase();
  }

  // Price / fee info only when present in OSM tags
  let price = null;
  if (tags.charge) price = String(tags.charge);
  else if (tags.fee === 'yes') price = 'Paid entry / fee applies';
  else if (tags.fee === 'no') price = 'Free';
  else if (tags.toll === 'no') price = 'Free';

  const typeLabel = [tags.cuisine, tags.amenity, tags.tourism, tags.healthcare, tags.shop, tags.historic]
    .filter(Boolean)
    .map((s) => String(s).replace(/_/g, ' '))
    .slice(0, 2)
    .join(' · ') || category;

  const osmId = `osm:${el.type}/${el.id}`;
  return {
    id: osmId,
    externalId: osmId,
    name: String(name).trim(),
    category,
    typeLabel: typeLabel.charAt(0).toUpperCase() + typeLabel.slice(1),
    lat,
    lng,
    openingHours: tags.opening_hours || null,
    price,
    phone: tags.phone || tags['contact:phone'] || tags['contact:mobile'] || null,
    website: tags.website || tags['contact:website'] || null,
    address: addressParts.length ? [...new Set(addressParts)].join(', ') : null,
    dietTags,
    cuisine: tags.cuisine || null,
    wheelchair: tags.wheelchair || null,
    source: 'overpass',
  };
}

class OverpassPlacesProvider extends PlacesProvider {
  constructor({
    endpoint = VTM_LIVE_CONFIG.overpassUrl,
    fallbackEndpoints = VTM_LIVE_CONFIG.overpassFallbackUrls || [],
    httpPost = axios.post,
  } = {}) {
    super('overpass');
    this.endpoint = endpoint;
    this.fallbackEndpoints = Array.isArray(fallbackEndpoints) ? fallbackEndpoints : [];
    this.httpPost = httpPost;
  }

  async searchNearby({
    category,
    query = null,
    lat,
    lng,
    radiusMeters = 2000,
    limit = 20,
    timeoutMs = VTM_LIVE_CONFIG.externalPlacesTimeoutMs,
  }) {
    const timeoutSec = Math.max(3, Math.ceil(timeoutMs / 1000) + 1);
    const overpassQL = buildOverpassQuery({ category, query, lat, lng, radiusMeters, timeoutSec });
    const endpointsToTry = [this.endpoint, ...this.fallbackEndpoints.filter((u) => u && u !== this.endpoint)];

    let lastErr = null;
    for (let i = 0; i < endpointsToTry.length; i++) {
      const targetEndpoint = endpointsToTry[i];
      try {
        const response = await this.httpPost(
          targetEndpoint,
          `data=${encodeURIComponent(overpassQL)}`,
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'User-Agent': 'Travenic-VTM-Live/1.0 (https://travenic.in)',
            },
            timeout: timeoutMs,
          }
        );

        const elements = Array.isArray(response?.data?.elements) ? response.data.elements : [];
        const seen = new Set();
        const places = [];

        for (const el of elements) {
          const normalized = normalizeOsmElement(el, category);
          if (!normalized) continue;
          if (seen.has(normalized.externalId)) continue;
          seen.add(normalized.externalId);
          places.push(normalized);
          if (places.length >= limit * 2) break;
        }

        return {
          places,
          provider: 'overpass',
          attribution: VTM_LIVE_CONFIG.osmAttribution,
        };
      } catch (err) {
        lastErr = err;
        const status = err?.response?.status;
        const retriable = !status || status === 429 || status >= 500 || err?.code === 'ECONNABORTED';
        if (!retriable || i === endpointsToTry.length - 1) {
          break;
        }
      }
    }

    const safeMsg = sanitizeErrorMessage(lastErr);
    const wrapped = new Error(`Overpass request failed: ${safeMsg}`);
    wrapped.code = lastErr?.code || 'PROVIDER_UNAVAILABLE';
    throw wrapped;
  }
}

module.exports = {
  OverpassPlacesProvider,
  buildOverpassQuery,
  normalizeOsmElement,
};
