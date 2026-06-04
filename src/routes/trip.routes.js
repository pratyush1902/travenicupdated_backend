const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const { createTrip, getTrips, getTripById, updateTripStatus, getActiveTrip, generateItinerary, getDayTimeline, rebuildDayTimeline, upsertTripStartDetails, upsertTripEndDetails, generateInviteLink, acceptInvite } = require('../controllers/trip.controller');

// All trip routes require authentication
router.use(authMiddleware);

// POST /trips
router.post('/', createTrip);
router.post('/:id/generate-itinerary', generateItinerary);

// Invite routes
router.post('/:id/invite', generateInviteLink);
router.post('/invite/:token/accept', acceptInvite);

// GET /trips
router.get('/', getTrips);

router.get('/active', getActiveTrip);

// GET /trips/:id
router.get('/:id', getTripById);

// PATCH /trips/:id/status
router.patch('/:id/status', updateTripStatus);

// PUT /trips/:id/start-details
router.put('/:id/start-details', upsertTripStartDetails);

// PUT /trips/:id/end-details
router.put('/:id/end-details', upsertTripEndDetails);

// GET /trips/:id/days/:dayId
router.get('/:id/days/:dayId', getDayTimeline);

// POST /trips/:id/days/:dayId/rebuild
router.post('/:id/days/:dayId/rebuild', rebuildDayTimeline);

module.exports = router;
