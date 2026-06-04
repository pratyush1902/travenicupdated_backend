const axios = require('axios');
const prisma = require('../config/database');
const logger = require('../utils/logger');

const ORS_API_KEY = process.env.OPENROUTESERVICE_API_KEY;
const ORS_URL = 'https://api.openrouteservice.org/v2/directions/driving-car';

/**
 * Route Service for calculating and caching geographic routes.
 */
class RouteService {
  /**
   * Gets a route between two spots, using cache if available.
   * @param {Object} fromSpot - Origin spot with latitude/longitude
   * @param {Object} toSpot - Destination spot with latitude/longitude
   * @returns {Promise<Object>} - Route data { distanceKm, travelTimeMinutes, geometry }
   */
  async getRouteBetweenSpots(fromSpot, toSpot) {
    if (!fromSpot || !toSpot) return null;

    try {
      // 1. Check cache (TravelRoute table)
      const existingRoute = await prisma.travelRoute.findUnique({
        where: {
          fromSpotId_toSpotId_travelMode: {
            fromSpotId: fromSpot.id,
            toSpotId: toSpot.id,
            travelMode: 'car'
          }
        }
      });

      // If we have a route with geometry, return it
      if (existingRoute && existingRoute.geometry) {
        return existingRoute;
      }

      const apiKey = process.env.OPENROUTESERVICE_API_KEY;
      console.log(`🔍 RouteService: API Key exists? ${!!apiKey}`);

      if (!apiKey) {
        logger.warn('OPENROUTESERVICE_API_KEY missing. Falling back to straight-line distance estimates.');
        return this._getFallbackRoute(fromSpot, toSpot);
      }

      logger.info(`Calculating route: ${fromSpot.name} -> ${toSpot.name}`);
      console.log(`🚗 Calling ORS API for ${fromSpot.name} to ${toSpot.name}...`);
      const response = await axios.post(
        ORS_URL,
        {
          coordinates: [
            [fromSpot.longitude, fromSpot.latitude],
            [toSpot.longitude, toSpot.latitude],
          ],
          radiuses: [2000, 2000]
        },
        {
          headers: {
            Authorization: ORS_API_KEY,
            'Content-Type': 'application/json',
          },
        }
      );

      const routeData = response.data.routes[0];
      const { distance, duration } = routeData.summary;
      const geometry = routeData.geometry;

      const distanceKm = parseFloat((distance / 1000).toFixed(2));
      const travelTimeMinutes = Math.round(duration / 60);

      // 3. Save/Update in DB
      const route = await prisma.travelRoute.upsert({
        where: {
          fromSpotId_toSpotId_travelMode: {
            fromSpotId: fromSpot.id,
            toSpotId: toSpot.id,
            travelMode: 'car'
          }
        },
        update: {
          distanceKm,
          travelTimeMinutes,
          geometry
        },
        create: {
          fromSpotId: fromSpot.id,
          toSpotId: toSpot.id,
          distanceKm,
          travelTimeMinutes,
          geometry,
          travelMode: 'car'
        }
      });

      return route;
    } catch (error) {
      const errorData = error.response?.data;
      if (errorData?.error?.code === 2001) {
        logger.info(`Spots too close for ORS routing, using fallback for: ${fromSpot.name} -> ${toSpot.name}`);
      } else {
        console.error('❌ RouteService ORS Error:', JSON.stringify(errorData || error.message));
        logger.error(`Error in RouteService: ${error.message}`);
      }
      return this._getFallbackRoute(fromSpot, toSpot);
    }
  }

  /**
   * Estimates distance if API fails or key is missing.
   */
  async _getFallbackRoute(fromSpot, toSpot) {
    // Basic haversine fallback (imported logic or call existing util)
    const { haversineDistance } = require('../utils/dist');
    const distance = haversineDistance(fromSpot.latitude, fromSpot.longitude, toSpot.latitude, toSpot.longitude);
    const time = Math.round((distance / 40) * 60); // 40km/h estimate

    return {
      distanceKm: parseFloat(distance.toFixed(2)),
      travelTimeMinutes: time,
      geometry: null
    };
  }

  /**
   * Combines multiple polylines for a day into a single string (if needed) or returns array.
   * Map clients usually handle arrays of polylines better.
   */
  combineDayPolylines(itinerarySpots) {
    return itinerarySpots
      .map(is => is.route?.geometry)
      .filter(Boolean);
  }
}

module.exports = new RouteService();
