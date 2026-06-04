const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const {
  generateItinerary,
  getTripItinerary,
  addItineraryItem,
  deleteItineraryItem,
  reorderItineraryItems,
  getDayGuide,
  getTodayTimeline,
  generateDaySlotsController,
  addSpotBlockController,
  recalculateDayRoutesController,
  getDayBalance,
  reorderBlocks,
  removeBlockController,
  addActivityBlockController,
  getGuideAdvice,
  rescheduleDayFromNow,
} = require('../controllers/itinerary.controller');

// All itinerary routes require auth
router.use(authMiddleware);

// POST /itinerary/reorder-blocks
router.post('/itinerary/reorder-blocks', reorderBlocks);

// GET /itinerary/day-balance/:dayId
router.get('/itinerary/day-balance/:dayId', getDayBalance);

// POST /itinerary/recalculate-route/:dayId
router.post('/itinerary/recalculate-route/:dayId', recalculateDayRoutesController);

// POST /itinerary/generate-slots/:dayId
router.post('/itinerary/generate-slots/:dayId', generateDaySlotsController);

// POST /itinerary/add-spot-block
router.post('/itinerary/add-spot-block', addSpotBlockController);

// DELETE /itinerary/block/:id
router.delete('/itinerary/block/:id', removeBlockController);

// POST /itinerary/add-activity
router.post('/itinerary/add-activity', addActivityBlockController);

// GET /trips/active/today
router.get('/trips/active/today', getTodayTimeline);

// GET /trips/:id/today
router.get('/trips/:id/today', getTodayTimeline);

// POST /trips/:id/generate-itinerary
router.post('/trips/:id/generate-itinerary', generateItinerary);

// GET /trips/:id/itinerary
router.get('/trips/:id/itinerary', getTripItinerary);

// POST /itinerary/add-spot
router.post('/itinerary/add-spot', addItineraryItem);

// DELETE /itinerary/remove-spot/:id
router.delete('/itinerary/remove-spot/:id', deleteItineraryItem);

// PATCH /itinerary/reorder
router.patch('/itinerary/reorder', reorderItineraryItems);

// GET /day-guide/:tripDayId
router.get('/day-guide/:tripDayId', getDayGuide);

// GET /itinerary/guide-advice
router.get('/itinerary/guide-advice', getGuideAdvice);

// POST /itinerary/reschedule-from-now
router.post('/itinerary/reschedule-from-now', rescheduleDayFromNow);

module.exports = router;
