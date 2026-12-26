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

  // Background geofences & offline leave reminders (iOS platform limit = 20 regions)
  maxGeofences: 20,
  leaveReminderAdvanceMinutes: 10,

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

  // Places & routing providers (places are strictly DB-only; OSRM is used for travel times only)
  placesProvider: 'db_only',
  externalPlacesEnabled: false,
  externalPlacesDailyLimit: parseIntEnv('PLACES_DAILY_LIMIT', 0),
  externalPlacesTimeoutMs: parseIntEnv('PLACES_TIMEOUT_MS', 5000),
  osrmUrl: process.env.OSRM_URL || 'https://router.project-osrm.org',
  osrmTableMaxCandidates: parseIntEnv('OSRM_TABLE_MAX_CANDIDATES', 25),
  osmAttribution: 'Travenic Verified Database',
  verifiedStaleMonths: 6,
  emergencyHospitalNumber: '112',

  // App release gate
  appPublished: parseBoolEnv('APP_PUBLISHED', false),

  /**
   * Returns effective daily limits for notifications and unprompted live alerts.
   * Production ALWAYS enforces unpromptedMessagesPerDay = 3 and ignores test overrides.
   */
  getDailyNotificationLimits({ isDemoAccount = false, demoAlertLimitOverride = null } = {}) {
    const baseLive = 3; // Locked production cap: VTM_LIVE_CONFIG.unpromptedMessagesPerDay
    const baseTotal = 6;
    if (process.env.NODE_ENV === 'production' || !parseBoolEnv('DEMO_MODE', false)) {
      return {
        liveAlertsDailyCap: baseLive,
        dailyCap: baseTotal,
      };
    }

    if (!isDemoAccount) {
      return {
        liveAlertsDailyCap: baseLive,
        dailyCap: baseTotal,
      };
    }

    const envOverride = parseIntEnv('DEMO_LIVE_ALERT_LIMIT', null);
    const rawLimit = demoAlertLimitOverride !== null && demoAlertLimitOverride !== undefined
      ? Number.parseInt(demoAlertLimitOverride, 10)
      : envOverride;

    if (Number.isFinite(rawLimit) && rawLimit > 0) {
      const clampedLive = Math.min(Math.max(rawLimit, 1), 50);
      return {
        liveAlertsDailyCap: clampedLive,
        dailyCap: Math.max(baseTotal, clampedLive + 3),
      };
    }

    return {
      liveAlertsDailyCap: baseLive,
      dailyCap: baseTotal,
    };
  },

  // Demo mode & dev simulator helpers
  isDemoModeEnabled() {
    return parseBoolEnv('DEMO_MODE', false);
  },
  getDemoFilter() {
    return parseBoolEnv('DEMO_MODE', false) ? {} : { isDemo: false };
  },
  assertSafeDemoMode() {
    if (process.env.NODE_ENV === 'production' && parseBoolEnv('DEMO_MODE', false)) {
      throw new Error(
        'FATAL STARTUP ERROR: DEMO_MODE=true is strictly forbidden when NODE_ENV=production. Set DEMO_MODE=false before starting in production.'
      );
    }
  },
};

module.exports = VTM_LIVE_CONFIG;
