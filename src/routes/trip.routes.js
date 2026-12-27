const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const { createTrip, getTrips, getTripById, updateTrip, updateTripStatus, getActiveTrip, generateItinerary, getDayTimeline, rebuildDayTimeline, upsertTripStartDetails, upsertTripEndDetails, generateInviteLink, acceptInvite, publishTemplate, listTemplates, cloneTemplate, deleteTrip } = require('../controllers/trip.controller');

// All trip routes require authentication
router.use(authMiddleware);

// Trip templates (registered before /:id so 'templates' isn't captured as an id)
router.get('/templates/list', listTemplates);
router.post('/templates/:id/clone', cloneTemplate);
router.post('/:id/template', publishTemplate);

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

// DELETE /trips/:id
router.delete('/:id', deleteTrip);

// PATCH & PUT /trips/:id — modify trip dates, duration, destinations
router.patch('/:id', updateTrip);
router.put('/:id', updateTrip);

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
