const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const adminMiddleware = require('../middleware/admin.middleware');
const {
  getDestinations,
  updateAdminCredentials,
  createDestination,
  updateDestination,
  deleteDestination,
  createTravelSpot,
  updateTravelSpot,
  deleteTravelSpot,
  createActivity,
  updateActivity,
  deleteActivity,
  getAdminUsers,
  updateUser,
  getUserDNA,
  recalculateUserDNA,
  getAdminTravelSpots,
  getAdminActivities,
  getAdminTrips,
  getAdminPayments,
  getZones,
  getExclusiveListings,
  createExclusiveListing,
  updateExclusiveListing,
  verifyExclusiveListing,
  deleteExclusiveListing,
  getAILogs,
  getAIMetrics
} = require('../controllers/admin.controller');
const {
  getAdminCircuits,
  createCircuit,
  updateCircuit,
  deleteCircuit,
  duplicateCircuit,
} = require('../controllers/circuit.controller');
const {
  getAdminPlaces,
  checkDuplicatePlace,
  createAdminPlace,
  updateAdminPlace,
  verifyAdminPlace,
  deleteAdminPlace,
  getPlaceCsvTemplate,
  importPlacesCsv,
  getPlaceDemandGaps,
  exportSpotsAuditCsv,
  importSpotsAuditCsv,
} = require('../controllers/adminPlaces.controller');

// All admin routes require auth + admin role
router.use(authMiddleware, adminMiddleware);

// Admin Profile
router.patch('/update-credentials', updateAdminCredentials);

// Zones
router.get('/zones/:destinationId', getZones);

// Destinations
router.get('/destinations', getDestinations);
router.post('/destinations', createDestination);
router.patch('/destinations/:id', updateDestination);
router.delete('/destinations/:id', deleteDestination);

// Travel Spots
router.get('/travel-spots', getAdminTravelSpots);
router.get('/spots/export-audit-csv', exportSpotsAuditCsv);
router.post('/spots/import-csv', importSpotsAuditCsv);
router.post('/travel-spots', createTravelSpot);
router.patch('/travel-spots/:id', updateTravelSpot);
router.delete('/travel-spots/:id', deleteTravelSpot);

// Verified Places (food, atm, fuel, toilet, pharmacy, hospital)
router.get('/places/csv-template', getPlaceCsvTemplate);
router.get('/places/demand-gaps', getPlaceDemandGaps);
router.post('/places/check-duplicate', checkDuplicatePlace);
router.post('/places/import-csv', importPlacesCsv);
router.get('/places', getAdminPlaces);
router.post('/places', createAdminPlace);
router.patch('/places/:id', updateAdminPlace);
router.post('/places/:id/verify', verifyAdminPlace);
router.delete('/places/:id', deleteAdminPlace);

// Activities
router.get('/activities', getAdminActivities);
router.post('/activities', createActivity);
router.patch('/activities/:id', updateActivity);
router.delete('/activities/:id', deleteActivity);

// Trips
router.get('/trips', getAdminTrips);

// Payments
router.get('/payments', getAdminPayments);

// Users
router.get('/users', getAdminUsers);
router.patch('/users/:id', updateUser);
router.get('/users/:id/dna', getUserDNA);
router.post('/users/:id/dna/recalculate', recalculateUserDNA);

// Exclusive Listings
router.get('/exclusive', getExclusiveListings);
router.post('/exclusive', createExclusiveListing);
router.patch('/exclusive/:id', updateExclusiveListing);
router.post('/exclusive/:id/verify', verifyExclusiveListing);
router.delete('/exclusive/:id', deleteExclusiveListing);

// AI Telemetry
router.get('/ai-logs', getAILogs);
router.get('/ai-metrics', getAIMetrics);

// Circuits
router.get('/circuits', getAdminCircuits);
router.post('/circuits', createCircuit);
router.patch('/circuits/:id', updateCircuit);
router.delete('/circuits/:id', deleteCircuit);
router.post('/circuits/:id/duplicate', duplicateCircuit);

module.exports = router;
