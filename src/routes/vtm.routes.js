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

router.use(authMiddleware);

// Location consent, active trip live location, and manual fallback stops
router.get('/location/consent', getLocationStatus);
router.put('/location/consent', updateLocationConsent);
router.put('/location', updateLiveLocation);
router.delete('/location', clearLiveLocation);
router.get('/location/stops', getFallbackStops);

// Travel Manager assistant — grounded chat about the active trip
router.post('/chat', aiBurstLimiter, chat);

// Adaptive replanning of the rest of today
router.post('/replan-day', aiBurstLimiter, replanDay);
router.post('/replan-day/apply', applyReplan);

module.exports = router;
