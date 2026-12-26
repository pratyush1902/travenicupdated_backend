const logger = require('../utils/logger');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');
const {
  getConsentStatus,
  setLocationConsent,
  upsertTripLiveLocation,
  getTripLiveLocationMeta,
  deleteUserLocations,
} = require('../services/location.service');
const { trackEvent } = require('../services/analytics.service');
const { buildVtmContext, extractFallbackStops } = require('./vtm.controller');

/**
 * GET /vtm/location/consent?tripId=
 * Returns the authenticated user's location consent status, safe metadata of any
 * stored active-trip location (no raw coordinates returned unless needed), and
 * today's stops for the "I'm at..." fallback picker.
 */
async function getLocationStatus(req, res) {
  try {
    const userId = req.user.userId;
    const tripId = req.query?.tripId ? String(req.query.tripId) : null;

    const [consent, ctx] = await Promise.all([
      getConsentStatus(userId),
      buildVtmContext(userId, tripId).catch(() => null),
    ]);

    if (!consent) {
      return res.status(404).json({ error: 'User not found.' });
    }

    let liveLocationMeta = null;
    if (ctx?.trip?.id && ctx.trip.userId === userId && consent.granted) {
      liveLocationMeta = await getTripLiveLocationMeta(userId, ctx.trip.id);
    }

    const fallbackStops = ctx ? extractFallbackStops(ctx) : [];

    return res.status(200).json({
      consent,
      liveLocation: liveLocationMeta,
      tripId: ctx?.trip?.id || null,
      destinationName: ctx?.destinationName || null,
      fallbackStops,
    });
  } catch (error) {
    logger.error('getLocationStatus error:', error.message);
    return res.status(500).json({ error: 'Failed to load location settings.' });
  }
}

/**
 * PUT /vtm/location/consent
 * Explicitly grant or revoke location consent. Turning it off deletes all stored
 * live trip locations for the user immediately.
 */
async function updateLocationConsent(req, res) {
  try {
    const userId = req.user.userId;
    const { granted, reason, source } = req.body || {};

    if (typeof granted !== 'boolean') {
      return res.status(400).json({ error: 'Boolean "granted" field is required.' });
    }

    const result = await setLocationConsent(userId, {
      granted,
      reason: typeof reason === 'string' ? reason : undefined,
      source: typeof source === 'string' ? source : 'app',
    });

    return res.status(200).json({
      message: granted
        ? 'Location consent saved.'
        : 'Location turned off and stored live location deleted.',
      consent: result,
    });
  } catch (error) {
    logger.error('updateLocationConsent error:', error.message);
    return res.status(500).json({ error: 'Failed to update location consent.' });
  }
}

/**
 * PUT /vtm/location
 * Validate and store the latest location for the authenticated trip owner's active trip.
 * Never logs raw coordinates.
 */
async function updateLiveLocation(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId, lat, lng, accuracy, timestamp, areaConfirmed, clientPlatform } = req.body || {};
    const resolvedPlatform = clientPlatform || req.headers?.['x-travenic-client'] || null;

    const result = await upsertTripLiveLocation({
      userId,
      tripId: tripId ? String(tripId) : null,
      lat,
      lng,
      accuracy,
      timestamp,
      areaConfirmed: Boolean(areaConfirmed),
      clientPlatform: resolvedPlatform ? String(resolvedPlatform) : null,
    });

    if (!result.ok) {
      return res.status(result.status || 400).json({
        error: sanitizeErrorMessage(result.error),
        code: result.code || undefined,
      });
    }

    return res.status(200).json(result);
  } catch (error) {
    logger.error('updateLiveLocation error:', sanitizeErrorMessage(error));
    return res.status(500).json({ error: 'Failed to process live location.' });
  }
}

/**
 * DELETE /vtm/location?tripId=
 * Deletes stored TripLiveLocation rows for the authenticated user.
 */
async function clearLiveLocation(req, res) {
  try {
    const userId = req.user.userId;
    const tripId = req.query?.tripId || req.body?.tripId || null;
    const count = await deleteUserLocations(userId, tripId ? String(tripId) : null);

    await trackEvent({
      userId,
      tripId: tripId ? String(tripId) : null,
      eventType: 'location_cleared',
      metadata: { clearedCount: count },
    });

    return res.status(200).json({ cleared: true, count });
  } catch (error) {
    logger.error('clearLiveLocation error:', error.message);
    return res.status(500).json({ error: 'Failed to clear live location.' });
  }
}

/**
 * GET /vtm/location/stops?tripId=
 * Returns today's itinerary stops for the "I'm at..." manual fallback picker.
 */
async function getFallbackStops(req, res) {
  try {
    const userId = req.user.userId;
    const tripId = req.query?.tripId ? String(req.query.tripId) : null;
    const ctx = await buildVtmContext(userId, tripId);

    return res.status(200).json({
      tripId: ctx?.trip?.id || null,
      destinationName: ctx?.destinationName || null,
      stops: ctx ? extractFallbackStops(ctx) : [],
    });
  } catch (error) {
    logger.error('getFallbackStops error:', error.message);
    return res.status(500).json({ error: 'Failed to load today stops.' });
  }
}

module.exports = {
  getLocationStatus,
  updateLocationConsent,
  updateLiveLocation,
  clearLiveLocation,
  getFallbackStops,
};
