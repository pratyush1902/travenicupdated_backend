const express = require('express');
const router = express.Router();
const {
  getStates,
  getDestinations,
  getSpotsByDestination,
  getSpots,
  getSpotById,
  getActivities,
  getActivityById,
  getSpotBySlug,
  getNearbySpots,
  getNearbySpotsByCoords,
} = require('../controllers/travel.controller');
const { getCurrentWeather } = require('../controllers/weather.controller');
const { getCircuits, getCircuitById } = require('../controllers/circuit.controller');

// GET /states
router.get('/states', getStates);

// GET /destinations   (optional ?stateId= filter)
router.get('/destinations', getDestinations);

// GET /spots/detail/:slug
router.get('/spots/detail/:slug', getSpotBySlug);

// GET /spots/:id/nearby
router.get('/spots/:id/nearby', getNearbySpots);

// GET /spots/nearby-coords
router.get('/spots/nearby-coords', getNearbySpotsByCoords);

// GET /spots          (optional ?destination_id= filter)
router.get('/spots', getSpots);

// GET /destinations/:id/spots
router.get('/destinations/:id/spots', getSpotsByDestination);

// GET /spots/:id
router.get('/spots/:id', getSpotById);

// GET /activities   (optional ?spotId= filter)
router.get('/activities', getActivities);

// GET /activities/:id
router.get('/activities/:id', getActivityById);

// GET /weather
router.get('/weather', getCurrentWeather);

// GET /circuits
router.get('/circuits', getCircuits);

// GET /circuits/:id
router.get('/circuits/:id', getCircuitById);

module.exports = router;
