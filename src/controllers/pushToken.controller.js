const pushService = require('../services/push.service');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');

/**
 * POST /api/notifications/push-token
 * Registers or refreshes the user's Expo/native push token in DevicePushToken.
 */
async function registerPushToken(req, res) {
  try {
    const userId = req.user.userId;
    const { token, platform, deviceId } = req.body || {};

    const result = await pushService.registerDevicePushToken({
      userId,
      token,
      platform,
      deviceId,
    });

    if (!result.valid) {
      return res.status(400).json({ error: result.error });
    }

    return res.status(200).json({
      saved: true,
      deviceToken: {
        id: result.record.id,
        platform: result.record.platform,
        deviceId: result.record.deviceId,
        updatedAt: result.record.updatedAt,
      },
    });
  } catch (error) {
    return res.status(500).json({ error: sanitizeErrorMessage(error.message) || 'Failed to save push token.' });
  }
}

/**
 * DELETE /api/notifications/push-token (and POST /push-token/remove fallback)
 * Removes ONLY the specified token or deviceId for the authenticated user (never other devices).
 */
async function unregisterPushToken(req, res) {
  try {
    const userId = req.user.userId;
    const token = req.body?.token || req.query?.token || null;
    const deviceId = req.body?.deviceId || req.query?.deviceId || null;

    if (!token && !deviceId) {
      return res.status(200).json({ removed: 0 });
    }

    const deletedCount = await pushService.removeDevicePushToken({
      userId,
      token,
      deviceId,
    });

    return res.status(200).json({ removed: deletedCount });
  } catch (error) {
    return res.status(500).json({ error: sanitizeErrorMessage(error.message) || 'Failed to remove push token.' });
  }
}

module.exports = {
  registerPushToken,
  unregisterPushToken,
};
