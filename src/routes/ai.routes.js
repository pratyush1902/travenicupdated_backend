const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const { aiBurstLimiter, aiDailyLimiter } = require('../middleware/rateLimit.middleware');
const { generateItinerary, streamItinerary, saveItinerary, parseReservation, generateTripBudget, generateTripChecklist, askDoubt, chatWithAssistant, transcribeVoiceAudio } = require('../controllers/ai.controller');

// All AI routes require auth
router.use(authMiddleware);

// POST /ai/voice-transcribe — Kora Voice Command Whisper STT
router.post('/voice-transcribe', aiBurstLimiter, transcribeVoiceAudio);

// POST /ai/chat — Agent A: Travenic Trip Assistant (Autonomous Concierge with Tool Calling)
router.post('/chat', aiBurstLimiter, chatWithAssistant);

// POST /ai/ask-doubt — Voyager AI grounded chat (rate limited)
router.post('/ask-doubt', aiBurstLimiter, askDoubt);

// POST /ai/generate-itinerary — standard JSON response (rate limited)
router.post('/generate-itinerary', aiBurstLimiter, aiDailyLimiter, generateItinerary);

// GET /ai/stream-itinerary — SSE streaming response (Tier 4, rate limited)
router.get('/stream-itinerary', aiBurstLimiter, aiDailyLimiter, streamItinerary);

// POST /ai/save-itinerary
router.post('/save-itinerary', saveItinerary);

// POST /ai/parse-reservation
router.post('/parse-reservation', parseReservation);

// POST /ai/generate-budget — grounded trip budget estimate (rate limited)
router.post('/generate-budget', aiBurstLimiter, generateTripBudget);

// POST /ai/generate-checklist — grounded packing suggestions (rate limited)
router.post('/generate-checklist', aiBurstLimiter, generateTripChecklist);

module.exports = router;
