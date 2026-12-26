/**
 * Single source of truth for all VTM Live thresholds, privacy policy defaults,
 * external provider limits, and tier split settings.
 */

function parseIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBoolEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === 'true' || raw === '1';
}

const VTM_LIVE_CONFIG = {
  // Core spatial & temporal thresholds
  arrivalRadiusMeters: 200,
  runningLateMinutes: 20,
  freeTimeMinutes: 45,
  offRouteKm: 5,
  locationStaleMinutes: 10,
  liveLocationRetentionHours: 24,
  maxAccuracyMeters: 500,
  maxFutureSkewMinutes: 5,

  // Nearby search & ranking
  searchRadiusStepsKm: [2, 5, 15],
  resultsPerAnswer: 3,

  // Proactive alerts & anti-spam (counted inside existing 6/day notification total)
  unpromptedMessagesPerDay: 3,
  totalNotificationsPerDay: 6,
  skipRepeatSameDay: true,
  quietHours: {
    start: '22:00',
    end: '07:00',
  },

  // Browser banner suppression
  browserBannerHideDays: 7,

  // Location consent & privacy
  locationConsentVersion: '2026-12-v1',

  // Tier & quota configuration
  freeNearbySearchesPerDay: parseIntEnv('VTM_FREE_NEARBY_DAILY_LIMIT', 10),
  freeNearbySearchEnabled: parseBoolEnv('VTM_FREE_NEARBY_ENABLED', true),
  tierSplit: {
    nearbySearch: 'FREE',
    liveTripHelp: 'PAID',
    backgroundAlerts: 'PAID',
  },

  // External places & routing providers
  placesProvider: process.env.PLACES_PROVIDER || (process.env.GOOGLE_PLACES_API_KEY ? 'google' : 'overpass'),
  externalPlacesDailyLimit: parseIntEnv('PLACES_DAILY_LIMIT', 200),
  externalPlacesTimeoutMs: parseIntEnv('PLACES_TIMEOUT_MS', 5000),
  overpassUrl: process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter',
  overpassFallbackUrls: process.env.OVERPASS_URL ? [] : ['https://overpass.private.coffee/api/interpreter'],
  nominatimUrl: process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org',
  osrmUrl: process.env.OSRM_URL || 'https://router.project-osrm.org',
  osrmTableMaxCandidates: parseIntEnv('OSRM_TABLE_MAX_CANDIDATES', 25),
  osmAttribution: '© OpenStreetMap contributors',

  // App release gate
  appPublished: parseBoolEnv('APP_PUBLISHED', false),
};

module.exports = VTM_LIVE_CONFIG;
