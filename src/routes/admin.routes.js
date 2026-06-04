const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const adminMiddleware = require('../middleware/admin.middleware');
const {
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
  getAdminTravelSpots,
  getAdminActivities,
  getAdminTrips,
  getAdminPayments,
  getZones,
  updateAdminCredentials,
  getAdminAILogs,
  getUserDNA,
  recalculateUserDNA
} = require('../controllers/admin.controller');
const {
  getAdminCircuits,
  createCircuit,
  updateCircuit,
  deleteCircuit,
  duplicateCircuit
} = require('../controllers/admin.circuit.controller');

// All admin routes require auth + admin role
router.use(authMiddleware, adminMiddleware);

// Admin Profile
router.patch('/update-credentials', updateAdminCredentials);

// Zones
router.get('/zones/:destinationId', getZones);

// Destinations
router.post('/destinations', createDestination);
router.patch('/destinations/:id', updateDestination);
router.delete('/destinations/:id', deleteDestination);

// Travel Spots
router.get('/travel-spots', getAdminTravelSpots);
router.post('/travel-spots', createTravelSpot);
router.patch('/travel-spots/:id', updateTravelSpot);
router.delete('/travel-spots/:id', deleteTravelSpot);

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

// AI Logs
router.get('/ai-logs', getAdminAILogs);

// Circuits Admin CRUD
router.get('/circuits', getAdminCircuits);
router.post('/circuits', createCircuit);
router.patch('/circuits/:id', updateCircuit);
router.delete('/circuits/:id', deleteCircuit);
router.post('/circuits/:id/duplicate', duplicateCircuit);

module.exports = router;


