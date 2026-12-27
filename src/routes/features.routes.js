const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const {
  // Feature 1
  getDashboardStats,
  // Feature 2
  toggleSpotVisit,
  getTripProgress,
  // Feature 3
  createShareLink,
  getSharedTrip,
  // Feature 4 
  forgotPassword,
  resetPassword,
  // Feature 5
  getRealWeather,
  // Feature 6
  getChecklist,
  addChecklistItem,
  addBulkChecklistItems,
  toggleChecklistItem,
  deleteChecklistItem,
  // Feature 7
  getTripBudget,
  updateTripBudget,
  // Feature 8
  getTripNotes,
  createTripNote,
  updateTripNote,
  deleteTripNote,
  // Feature 9
  exploreDestinations,
  explorePopularSpots,
  // Feature 10
  getTripTransport,
  updateTripTransport,
  getTransportMarketplace,
} = require('../controllers/features.controller');
const { getTripRecap, getSharedRecap } = require('../controllers/recap.controller');
const { upsertReview, listReviews, getMyReview, deleteReview } = require('../controllers/review.controller');

// ─── Public Routes (no auth) ────────────────────────────────────────────

// Feature 4: Forgot Password
router.post('/auth/forgot-password', forgotPassword);
router.post('/auth/reset-password', resetPassword);

// Feature 3: View Shared Trip
router.get('/shared/trip/:token', getSharedTrip);
router.get('/shared/trip/:token/recap', getSharedRecap);

// Spot reviews (public read)
router.get('/spots/:spotId/reviews', listReviews);

// Feature 5: Real Weather
router.get('/weather', getRealWeather);

// Feature 9: Explore (public)
router.get('/explore/destinations', exploreDestinations);
router.get('/explore/spots/popular', explorePopularSpots);

// ─── Protected Routes (require auth) ────────────────────────────────────

router.use(authMiddleware);

// Trip recap (Trip Memories)
router.get('/trips/:tripId/recap', getTripRecap);

// Spot reviews (verified visitors only)
router.post('/spots/:spotId/reviews', upsertReview);
router.get('/spots/:spotId/reviews/me', getMyReview);
router.delete('/spots/:spotId/reviews', deleteReview);

// Feature 1: Dashboard Stats
router.get('/users/me/stats', getDashboardStats);

// Feature 2: Spot Visited Toggle
router.post('/spots/visit', toggleSpotVisit);
router.get('/trips/:tripId/progress', getTripProgress);

// Feature 3: Share Trip
router.post('/trips/:tripId/share', createShareLink);

// Feature 6: Checklist
router.get('/trips/:tripId/checklist', getChecklist);
router.post('/trips/:tripId/checklist', addChecklistItem);
router.post('/trips/:tripId/checklist/bulk', addBulkChecklistItems);
router.patch('/checklist/:itemId/toggle', toggleChecklistItem);
router.delete('/checklist/:itemId', deleteChecklistItem);

// Feature 7: Budget
router.get('/trips/:tripId/budget', getTripBudget);
router.patch('/trips/:tripId/budget', updateTripBudget);

// Feature 8: Notes / Journal
router.get('/trips/:tripId/notes', getTripNotes);
router.post('/trips/:tripId/notes', createTripNote);
router.patch('/notes/:noteId', updateTripNote);
router.delete('/notes/:noteId', deleteTripNote);

// Feature 10: Transport
router.get('/trips/:tripId/transport', getTripTransport);
router.patch('/trips/:tripId/transport', updateTripTransport);
router.get('/transport/marketplace', getTransportMarketplace);

module.exports = router;
