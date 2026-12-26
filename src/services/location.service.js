const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const { trackEvent } = require('./analytics.service');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');

const MAX_ACCEPTABLE_ACCURACY_METERS = 500000; // 500 km sanity ceiling
const MIN_VALID_YEAR = 2020;

function toFiniteNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Validate incoming GPS coordinates, accuracy, and timestamp.
 * Never logs raw coordinates.
 */
function validateLocationPayload(input, { now = new Date() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, error: 'Location payload must be an object with lat, lng, accuracy, and timestamp.' };
  }

  const lat = toFiniteNumber(input.lat);
  const lng = toFiniteNumber(input.lng);

  if (lat === null || lng === null) {
    return { valid: false, error: 'Valid numeric lat and lng are required.' };
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { valid: false, error: 'Coordinates out of valid Earth bounds.' };
  }
  if (lat === 0 && lng === 0) {
    return { valid: false, error: 'Impossible coordinates (0, 0) rejected.' };
  }

  let accuracy = null;
  if (input.accuracy !== undefined && input.accuracy !== null && input.accuracy !== '') {
    const parsedAcc = toFiniteNumber(input.accuracy);
    if (parsedAcc === null || parsedAcc < 0 || parsedAcc > MAX_ACCEPTABLE_ACCURACY_METERS) {
      return { valid: false, error: 'Invalid location accuracy value.' };
    }
    accuracy = parsedAcc;
  }

  if (input.timestamp === undefined || input.timestamp === null || input.timestamp === '') {
    return { valid: false, error: 'Location timestamp is required.' };
  }
  const capturedAt = typeof input.timestamp === 'number'
    ? new Date(input.timestamp)
    : new Date(String(input.timestamp));

  if (Number.isNaN(capturedAt.getTime()) || capturedAt.getUTCFullYear() < MIN_VALID_YEAR) {
    return { valid: false, error: 'Invalid location timestamp.' };
  }

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const futureLimitMs = nowMs + VTM_LIVE_CONFIG.maxFutureSkewMinutes * 60 * 1000;
  if (capturedAt.getTime() > futureLimitMs) {
    return { valid: false, error: 'Location timestamp cannot be in the future.' };
  }

  const ageMinutes = Math.max(0, (nowMs - capturedAt.getTime()) / 60000);
  const isStale = ageMinutes > VTM_LIVE_CONFIG.locationStaleMinutes;
  const needsAreaConfirmation = accuracy === null || accuracy > VTM_LIVE_CONFIG.maxAccuracyMeters;

  return {
    valid: true,
    coords: { lat, lng, accuracy, capturedAt },
    ageMinutes: Math.round(ageMinutes * 10) / 10,
    isStale,
    needsAreaConfirmation,
  };
}

async function getConsentStatus(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      locationConsentGranted: true,
      locationConsentAt: true,
      locationConsentVersion: true,
      locationRevokedAt: true,
    },
  });

  if (!user) return null;

  return {
    granted: Boolean(user.locationConsentGranted),
    grantedAt: user.locationConsentAt,
    version: user.locationConsentVersion,
    revokedAt: user.locationRevokedAt,
    currentVersion: VTM_LIVE_CONFIG.locationConsentVersion,
  };
}

async function deleteTripLocation(tripId) {
  if (!tripId) return 0;
  const res = await prisma.tripLiveLocation.deleteMany({ where: { tripId } });
  return res.count;
}

async function deleteTripLocations(tripIds) {
  if (!Array.isArray(tripIds) || tripIds.length === 0) return 0;
  const res = await prisma.tripLiveLocation.deleteMany({
    where: { tripId: { in: tripIds } },
  });
  return res.count;
}

async function deleteUserLocations(userId, tripId = null) {
  if (!userId) return 0;
  const where = tripId ? { userId, tripId } : { userId };
  const res = await prisma.tripLiveLocation.deleteMany({ where });
  return res.count;
}

async function setLocationConsent(userId, { granted, reason, source = 'unknown' }) {
  const now = new Date();
  const isGranted = Boolean(granted);

  const data = isGranted
    ? {
        locationConsentGranted: true,
        locationConsentAt: now,
        locationConsentVersion: VTM_LIVE_CONFIG.locationConsentVersion,
        locationRevokedAt: null,
      }
    : {
        locationConsentGranted: false,
        locationRevokedAt: now,
      };

  const updated = await prisma.user.update({
    where: { id: userId },
    data,
    select: {
      locationConsentGranted: true,
      locationConsentAt: true,
      locationConsentVersion: true,
      locationRevokedAt: true,
    },
  });

  let deletedLocations = 0;
  if (!isGranted) {
    deletedLocations = await deleteUserLocations(userId);
  }

  const eventType = isGranted
    ? 'location_permission_granted'
    : reason === 'denied'
      ? 'location_permission_denied'
      : 'location_permission_revoked';

  await trackEvent({
    userId,
    eventType,
    metadata: {
      source,
      reason: reason || (isGranted ? 'granted' : 'revoked'),
      version: VTM_LIVE_CONFIG.locationConsentVersion,
    },
  });

  return {
    granted: Boolean(updated.locationConsentGranted),
    grantedAt: updated.locationConsentAt,
    version: updated.locationConsentVersion,
    revokedAt: updated.locationRevokedAt,
    currentVersion: VTM_LIVE_CONFIG.locationConsentVersion,
    deletedLocations,
  };
}

/**
 * Store latest location for an active trip owned by the user.
 * - Never writes to Trip itself (uses separate TripLiveLocation table).
 * - Only stores when consent is granted and user is the trip owner.
 * - Never stores for members or finished trips or >500m unconfirmed accuracy.
 */
async function upsertTripLiveLocation({
  userId,
  tripId = null,
  lat,
  lng,
  accuracy,
  timestamp,
  areaConfirmed = false,
  clientPlatform = null,
}) {
  const validation = validateLocationPayload({ lat, lng, accuracy, timestamp });
  if (!validation.valid) {
    return { ok: false, status: 400, error: sanitizeErrorMessage(validation.error) };
  }

  // Browser location is strictly one-time and must NEVER be written to TripLiveLocation.
  // Require explicit mobile origin to persist live trip coordinates.
  if (clientPlatform !== 'mobile') {
    return {
      ok: true,
      stored: false,
      ephemeralOnly: true,
      isStale: validation.isStale,
      needsAreaConfirmation: validation.needsAreaConfirmation,
      accuracy: validation.coords.accuracy,
    };
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { locationConsentGranted: true },
  });
  if (!user) {
    return { ok: false, status: 404, error: 'User not found.' };
  }
  if (!user.locationConsentGranted) {
    return {
      ok: false,
      status: 403,
      code: 'LOCATION_CONSENT_REQUIRED',
      error: 'Location consent has not been granted or has been turned off.',
    };
  }

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  let trip = null;
  if (tripId) {
    trip = await prisma.trip.findUnique({
      where: { id: tripId },
      select: {
        id: true,
        userId: true,
        status: true,
        members: { where: { userId }, select: { userId: true } },
      },
    });
    if (!trip) {
      return { ok: false, status: 404, error: 'Trip not found.' };
    }
    if (trip.userId !== userId) {
      if (trip.members.length > 0) {
        return {
          ok: true,
          stored: false,
          memberEphemeralOnly: true,
          isStale: validation.isStale,
          needsAreaConfirmation: validation.needsAreaConfirmation,
          accuracy: validation.coords.accuracy,
        };
      }
      return { ok: false, status: 403, error: 'Access denied.' };
    }
  } else {
    trip = await prisma.trip.findFirst({
      where: {
        userId,
        status: { in: ['ONGOING', 'PLANNED', 'CONFIRMED'] },
        endDate: { gte: todayStart },
      },
      orderBy: [{ status: 'desc' }, { updatedAt: 'desc' }],
      select: { id: true, userId: true, status: true },
    });
  }

  if (!trip) {
    return {
      ok: true,
      stored: false,
      noActiveOwnedTrip: true,
      isStale: validation.isStale,
      needsAreaConfirmation: validation.needsAreaConfirmation,
      accuracy: validation.coords.accuracy,
    };
  }

  if (['COMPLETED', 'CANCELLED'].includes(trip.status)) {
    await deleteTripLocation(trip.id);
    return {
      ok: true,
      stored: false,
      tripEnded: true,
      isStale: validation.isStale,
      needsAreaConfirmation: validation.needsAreaConfirmation,
      accuracy: validation.coords.accuracy,
    };
  }

  if (validation.needsAreaConfirmation && !areaConfirmed) {
    return {
      ok: true,
      stored: false,
      tripId: trip.id,
      needsAreaConfirmation: true,
      isStale: validation.isStale,
      accuracy: validation.coords.accuracy,
    };
  }

  const saved = await prisma.tripLiveLocation.upsert({
    where: { tripId: trip.id },
    create: {
      tripId: trip.id,
      userId,
      latitude: validation.coords.lat,
      longitude: validation.coords.lng,
      accuracy: validation.coords.accuracy,
      capturedAt: validation.coords.capturedAt,
    },
    update: {
      userId,
      latitude: validation.coords.lat,
      longitude: validation.coords.lng,
      accuracy: validation.coords.accuracy,
      capturedAt: validation.coords.capturedAt,
    },
    select: {
      tripId: true,
      accuracy: true,
      capturedAt: true,
      updatedAt: true,
    },
  });

  return {
    ok: true,
    stored: true,
    tripId: saved.tripId,
    capturedAt: saved.capturedAt,
    accuracy: saved.accuracy,
    isStale: validation.isStale,
    needsAreaConfirmation: validation.needsAreaConfirmation,
  };
}

/**
 * Only the authenticated trip owner with active consent may read TripLiveLocation.
 * Strictly refuses to return/use any row older than VTM_LIVE_CONFIG.locationStaleMinutes (10 min).
 */
async function getTripLiveLocation(userId, tripId, { now = new Date() } = {}) {
  if (!userId || !tripId) return null;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { locationConsentGranted: true },
  });
  if (!user?.locationConsentGranted) return null;

  const row = await prisma.tripLiveLocation.findFirst({
    where: {
      tripId,
      userId,
      trip: { userId, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
    },
  });
  if (!row) return null;

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const capturedAgeMinutes = Math.max(0, (nowMs - new Date(row.capturedAt).getTime()) / 60000);
  const updatedAgeMinutes = Math.max(0, (nowMs - new Date(row.updatedAt).getTime()) / 60000);
  const ageMinutes = Math.max(capturedAgeMinutes, updatedAgeMinutes);

  if (ageMinutes > VTM_LIVE_CONFIG.locationStaleMinutes) {
    return null;
  }

  return {
    tripId: row.tripId,
    lat: row.latitude,
    lng: row.longitude,
    accuracy: row.accuracy,
    capturedAt: row.capturedAt,
    ageMinutes: Math.round(ageMinutes * 10) / 10,
    isStale: false,
  };
}

/**
 * Coordinate-free metadata for Settings status & "Clear stored" controls.
 */
async function getTripLiveLocationMeta(userId, tripId, { now = new Date() } = {}) {
  if (!userId || !tripId) return null;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { locationConsentGranted: true },
  });
  if (!user?.locationConsentGranted) return null;

  const row = await prisma.tripLiveLocation.findFirst({
    where: {
      tripId,
      userId,
      trip: { userId, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
    },
    select: {
      tripId: true,
      accuracy: true,
      capturedAt: true,
      updatedAt: true,
    },
  });
  if (!row) return null;

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const ageMinutes = Math.max(0, (nowMs - new Date(row.capturedAt).getTime()) / 60000);
  return {
    stored: true,
    tripId: row.tripId,
    accuracy: row.accuracy,
    capturedAt: row.capturedAt,
    ageMinutes: Math.round(ageMinutes * 10) / 10,
    isStale: ageMinutes > VTM_LIVE_CONFIG.locationStaleMinutes,
  };
}

/**
 * Delete TripLiveLocation rows older than liveLocationRetentionHours (default 24 hours).
 * Ensures locations cannot linger indefinitely if permission is removed without reopening the app.
 */
async function purgeExpiredTripLiveLocations({
  maxAgeHours = VTM_LIVE_CONFIG.liveLocationRetentionHours,
  now = new Date(),
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const cutoff = new Date(nowMs - maxAgeHours * 60 * 60 * 1000);
  const res = await prisma.tripLiveLocation.deleteMany({
    where: {
      OR: [
        { capturedAt: { lt: cutoff } },
        { updatedAt: { lt: cutoff } },
      ],
    },
  });
  return res.count;
}

module.exports = {
  validateLocationPayload,
  getConsentStatus,
  setLocationConsent,
  upsertTripLiveLocation,
  getTripLiveLocation,
  getTripLiveLocationMeta,
  purgeExpiredTripLiveLocations,
  deleteTripLocation,
  deleteTripLocations,
  deleteUserLocations,
};
