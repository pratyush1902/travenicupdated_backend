const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const { aiBurstLimiter } = require('../middleware/rateLimit.middleware');
const { chat, replanDay, applyReplan } = require('../controllers/vtm.controller');
const {
  getLocationStatus,
  updateLocationConsent,
  updateLiveLocation,
  clearLiveLocation,
  getFallbackStops,
} = require('../controllers/vtmLocation.controller');
const { searchNearbyMore, confirmAddNearbyToPlan } = require('../controllers/vtmNearby.controller');
const { evaluateLive, applyLive, skipLive, undoLive, visitCheckInLive, getAppStatus, registerAppNotifyInterest, trackBrowserBannerEvent } = require('../controllers/vtmLive.controller');
const { handleGeofenceEvent, getDebugStatus } = require('../controllers/vtmGeofence.controller');

// Public app release flag for web browser banner
router.get('/app-config', getAppStatus);

router.use(authMiddleware);

router.post('/app-notify-me', registerAppNotifyInterest);
router.post('/analytics/banner', trackBrowserBannerEvent);

// Location consent, active trip live location, and manual fallback stops
router.get('/location/consent', getLocationStatus);
router.put('/location/consent', updateLocationConsent);
router.put('/location', updateLiveLocation);
router.delete('/location', clearLiveLocation);
router.get('/location/stops', getFallbackStops);

// Nearby search ("Show more") & confirmed Add to Plan actions
router.post('/nearby/search', aiBurstLimiter, searchNearbyMore);
router.post('/nearby/add-to-plan', confirmAddNearbyToPlan);

// Live Trip Help state machine & plan adjustment confirmation / undo
router.post('/live/evaluate', evaluateLive);
router.post('/live/apply', applyLive);
router.post('/live/skip', skipLive);
router.post('/live/undo', undoLive);
router.post('/live/visit-checkin', visitCheckInLive);
router.post('/live/geofence-event', handleGeofenceEvent);
router.get('/live/debug-status', getDebugStatus);

// Travel Manager assistant — grounded chat about the active trip
router.post('/chat', aiBurstLimiter, chat);

// Adaptive replanning of the rest of today
router.post('/replan-day', aiBurstLimiter, replanDay);
router.post('/replan-day/apply', applyReplan);

// Development-only Live Simulator (NEVER mounted in production)
if (process.env.NODE_ENV !== 'production') {
  const { getSimulatorPresets, applySimulatedState } = require('../controllers/vtmDev.controller');
  router.get('/dev/simulator/presets', getSimulatorPresets);
  router.post('/dev/simulator', applySimulatedState);
}

module.exports = router;
