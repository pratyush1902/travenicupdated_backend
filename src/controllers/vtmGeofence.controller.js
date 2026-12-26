const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const vtmService = require('../services/vtm.service');
const { triggerLiveAlertFromGeofence } = require('../services/vtmGeofence.service');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');

/**
 * POST /api/vtm/live/geofence-event
 * Triggered by mobile geofencing on arrival/exit of a scheduled stop,
 * or on reconnect (`recordOnlyOffline: true`) to sync offline local arrivals without duplicate push.
 */
async function handleGeofenceEvent(req, res) {
  try {
    const userId = req.user.userId;
    const {
      tripId,
      blockId = null,
      spotId = null,
      eventType = 'enter',
      recordOnlyOffline = false,
      deliveredLocallyAt = null,
    } = req.body || {};

    const result = await triggerLiveAlertFromGeofence({
      userId,
      tripId,
      blockId,
      spotId,
      eventType,
      recordOnlyOffline: Boolean(recordOnlyOffline),
      deliveredLocallyAt,
    });

    if (result.status && result.status >= 400) {
      return res.status(result.status).json(result.body || { error: result.error });
    }

    return res.status(200).json(result);
  } catch (error) {
    return res.status(500).json({ error: sanitizeErrorMessage(error.message) || 'Failed to process geofence event.' });
  }
}

/**
 * GET /api/vtm/live/debug-status
 * Safe diagnostic telemetry for test-build debug screen (zero GPS coordinates exposed).
 */
async function getDebugStatus(req, res) {
  try {
    const userId = req.user.userId;
    const [liveAlertsToday, totalNotificationsToday, limits, tokensCount, user] = await Promise.all([
      vtmService.todaysLiveAlertCount(userId),
      vtmService.todaysNotificationCount(userId),
      vtmService.getEffectiveLimitsForUser(userId),
      prisma.devicePushToken.count({ where: { userId } }),
      prisma.user.findUnique({ where: { id: userId }, select: { isDemo: true, email: true } }),
    ]);

    return res.status(200).json({
      liveAlertsToday,
      liveAlertsLimit: limits.liveAlertsDailyCap,
      totalNotificationsToday,
      totalDailyLimit: limits.dailyCap,
      devicePushTokensCount: tokensCount,
      isDemoAccount: Boolean(
        user && (user.isDemo || String(user.email || '').toLowerCase() === 'demo@travenic.com')
      ),
      demoModeEnabled: VTM_LIVE_CONFIG.isDemoModeEnabled(),
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    return res.status(500).json({ error: sanitizeErrorMessage(error.message) || 'Failed to load live debug status.' });
  }
}

module.exports = {
  handleGeofenceEvent,
  getDebugStatus,
};
