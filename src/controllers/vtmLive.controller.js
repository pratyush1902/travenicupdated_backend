const logger = require('../utils/logger');
const { validateLocationPayload } = require('../services/location.service');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');
const {
  evaluateLiveTripForUser,
  applyLiveProposal,
  undoLiveChange,
  skipLiveSuggestion,
  recordVisitCheckIn,
} = require('../services/tripState.service');
const { trackEvent } = require('../services/analytics.service');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const prisma = require('../config/database');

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

/**
 * GET /api/vtm/app-config
 * Returns mobile release status (APP_PUBLISHED flag) & deep-link/store metadata.
 */
async function getAppStatus(_req, res) {
  const appPublished = process.env.APP_PUBLISHED === 'true' || process.env.APP_PUBLISHED === '1'
    ? true
    : process.env.APP_PUBLISHED === 'false' || process.env.APP_PUBLISHED === '0'
    ? false
    : Boolean(VTM_LIVE_CONFIG.appPublished);

  return res.status(200).json({
    appPublished,
    bannerHideDays: VTM_LIVE_CONFIG.browserBannerHideDays || 7,
    appLinks: {
      schemeBase: 'travenic://',
      universalBase: process.env.APP_UNIVERSAL_LINK_BASE || 'https://travenic.com/app',
    },
    storeUrls: {
      android: process.env.ANDROID_STORE_URL || 'https://play.google.com/store/apps/details?id=com.travenic.app',
      ios: process.env.IOS_STORE_URL || 'https://apps.apple.com/app/travenic',
    },
  });
}

/**
 * POST /api/vtm/app-notify-me
 * Saves authenticated traveler's interest when APP_PUBLISHED=false (zero coordinates).
 */
async function registerAppNotifyInterest(req, res) {
  try {
    const userId = req.user.userId;
    const tripId = req.body?.tripId ? String(req.body.tripId) : null;
    const source = req.body?.source ? String(req.body.source).slice(0, 50) : 'browser_banner';

    const existing = await prisma.analyticsEvent.findFirst({
      where: { userId, eventType: 'app_coming_soon_notify_interest' },
    });

    if (!existing) {
      await trackEvent({
        userId,
        tripId,
        eventType: 'app_coming_soon_notify_interest',
        metadata: { source, channel: 'in_app_or_email' },
      });
    }

    return res.status(200).json({
      saved: true,
      alreadyRegistered: Boolean(existing),
      message: "You're on the notify list! We'll message you when the Travenic mobile app is published.",
    });
  } catch (err) {
    logger.error('registerAppNotifyInterest error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Could not save your notification preference right now.' });
  }
}

const ALLOWED_BANNER_EVENTS = new Set([
  'browser_banner_open_app',
  'browser_banner_continue',
  'browser_popup_get_app',
  'browser_popup_not_now',
  'browser_popup_notify_me',
  'browser_live_feature_tapped',
]);

async function trackBrowserBannerEvent(req, res) {
  try {
    const userId = req.user.userId;
    const eventType = String(req.body?.eventType || '');
    if (!ALLOWED_BANNER_EVENTS.has(eventType)) {
      return res.status(400).json({ error: 'Unsupported banner analytics eventType.' });
    }
    const tripId = req.body?.tripId ? String(req.body.tripId) : null;
    const surface = req.body?.surface ? String(req.body.surface).slice(0, 40) : 'browser';
    await trackEvent({
      userId,
      tripId,
      eventType,
      metadata: { surface },
    });
    return res.status(200).json({ tracked: true });
  } catch {
    return res.status(200).json({ tracked: false });
  }
}

async function visitCheckInLive(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId, blockId, spotId = null, response } = req.body || {};
    const out = await recordVisitCheckIn({ userId, tripId, blockId, spotId, response });
    if (!out.ok) return res.status(out.status || 400).json(out);
    return res.status(200).json(out);
  } catch (err) {
    logger.error('visitCheckInLive error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Could not save stop check-in response.' });
  }
}

module.exports = {
  evaluateLive,
  applyLive,
  skipLive,
  undoLive,
  visitCheckInLive,
  getAppStatus,
  registerAppNotifyInterest,
  trackBrowserBannerEvent,
};
