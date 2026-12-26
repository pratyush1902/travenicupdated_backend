const logger = require('../utils/logger');
const { validateLocationPayload } = require('../services/location.service');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');
const {
  evaluateLiveTripForUser,
  applyLiveProposal,
  undoLiveChange,
  skipLiveSuggestion,
} = require('../services/tripState.service');
const { trackEvent } = require('../services/analytics.service');

/**
 * POST /api/vtm/live/evaluate
 * Evaluates current trip state in mobile app. Browser requests to live guidance receive
 * MOBILE_ONLY_LIVE_HELP so normal chat/nearby search remain uninterrupted.
 */
async function evaluateLive(req, res) {
  try {
    const userId = req.user.userId;
    const {
      tripId = null,
      location = null,
      simulatedNow = null,
      forceNoActiveTrip = false,
      clientPlatform = null,
    } = req.body || {};

    if (clientPlatform === 'browser') {
      return res.status(403).json({
        code: 'MOBILE_ONLY_LIVE_HELP',
        error: "Live location guidance isn't available in the browser. Your trip is already saved, so just log in to the app and continue.",
      });
    }

    const evalNow = process.env.NODE_ENV !== 'production' && simulatedNow
      ? new Date(simulatedNow)
      : new Date();

    if (location !== null && location !== undefined) {
      const validation = validateLocationPayload(location, { now: evalNow });
      if (!validation.valid) {
        return res.status(400).json({ error: sanitizeErrorMessage(validation.error), code: 'INVALID_LOCATION' });
      }
    }

    const result = await evaluateLiveTripForUser({
      userId,
      tripId,
      location,
      now: evalNow,
      forceNoActiveTrip: process.env.NODE_ENV !== 'production' ? Boolean(forceNoActiveTrip) : false,
    });

    if (!result.ok) {
      return res.status(result.status || 402).json(result);
    }

    if (result.state && result.state !== 'ON_TRACK' && !result.suppressedToday) {
      await trackEvent({
        userId,
        tripId: result.tripId || null,
        eventType: 'vtm_live_suggestion_shown',
        metadata: { state: result.state },
      });
    }

    return res.status(200).json(result);
  } catch (err) {
    logger.error('evaluateLive error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Could not evaluate live trip status right now.' });
  }
}

/**
 * POST /api/vtm/live/apply
 */
async function applyLive(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId, proposal, confirmed } = req.body || {};
    const out = await applyLiveProposal({ userId, tripId, proposal, confirmed: Boolean(confirmed) });
    if (!out.ok) {
      return res.status(out.status || 400).json(out);
    }
    return res.status(200).json(out);
  } catch (err) {
    logger.error('applyLive error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Could not apply live itinerary change.' });
  }
}

/**
 * POST /api/vtm/live/skip
 */
async function skipLive(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId, state, actionType } = req.body || {};
    const out = await skipLiveSuggestion({ userId, tripId, state, actionType });
    if (!out.ok) return res.status(out.status || 400).json(out);
    return res.status(200).json(out);
  } catch (err) {
    logger.error('skipLive error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to record keep plan choice.' });
  }
}

/**
 * POST /api/vtm/live/undo
 */
async function undoLive(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId, snapshotId } = req.body || {};
    const out = await undoLiveChange({ userId, tripId, snapshotId: snapshotId || null });
    if (!out.ok) return res.status(out.status || 400).json(out);
    return res.status(200).json(out);
  } catch (err) {
    logger.error('undoLive error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Could not undo last itinerary change.' });
  }
}

module.exports = {
  evaluateLive,
  applyLive,
  skipLive,
  undoLive,
};
