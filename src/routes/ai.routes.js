const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const { generateItinerary, streamItinerary, saveItinerary, askDoubt } = require('../controllers/ai.controller');

// All AI routes require auth
router.use(authMiddleware);

// POST /ai/generate-itinerary — standard JSON response
router.post('/generate-itinerary', generateItinerary);

// GET /ai/stream-itinerary — SSE streaming response (Tier 4)
router.get('/stream-itinerary', streamItinerary);

// POST /ai/save-itinerary
router.post('/save-itinerary', saveItinerary);

// POST /ai/ask-doubt
router.post('/ask-doubt', askDoubt);

module.exports = router;
