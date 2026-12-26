const { triggerLiveAlertFromGeofence } = require('../services/vtmGeofence.service');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');

/**
 * POST /api/vtm/live/geofence-event
 * Triggered by mobile geofencing on arrival/exit of a scheduled stop.
 * Accepts discrete stop/block IDs only (never logs or requires raw GPS coordinates).
 */
async function handleGeofenceEvent(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId, blockId = null, spotId = null, eventType = 'enter' } = req.body || {};

    const result = await triggerLiveAlertFromGeofence({
      userId,
      tripId,
      blockId,
      spotId,
      eventType,
    });

    if (result.status && result.status >= 400) {
      return res.status(result.status).json(result.body || { error: result.error });
    }

    return res.status(200).json(result);
  } catch (error) {
    return res.status(500).json({ error: sanitizeErrorMessage(error.message) || 'Failed to process geofence event.' });
  }
}

module.exports = {
  handleGeofenceEvent,
};
