require('dotenv').config();
const axios = require('axios');
const prisma = require('../src/config/database');
const logger = require('../src/utils/logger');

const ORS_API_KEY = process.env.OPENROUTESERVICE_API_KEY;
const ORS_URL = 'https://api.openrouteservice.org/v2/directions/driving-car';

async function generateRoutes() {
  console.log('🚀 Generating routes...\n');

  try {
    // 1. Fetch all travel spots
    const spots = await prisma.travelSpot.findMany();
    if (spots.length < 2) {
      console.log('⚠️ Not enough travel spots to generate routes.');
      return;
    }

    console.log(`📍 Found ${spots.length} travel spots. Calculating pairs...\n`);

    const routesToCreate = [];

    // 2. Loop through every pair of travel spots
    for (let i = 0; i < spots.length; i++) {
      for (let j = 0; j < spots.length; j++) {
        // 3. Skip identical spots
        if (i === j) continue;

        const fromSpot = spots[i];
        const toSpot = spots[j];

        // Check if route already exists in database (to avoids duplicates)
        const existingRoute = await prisma.travelRoute.findUnique({
          where: {
            fromSpotId_toSpotId_travelMode: {
              fromSpotId: fromSpot.id,
              toSpotId: toSpot.id,
              travelMode: 'car',
            },
          },
        });

        if (existingRoute) {
          // console.log(`⏭️ Route already exists: ${fromSpot.name} → ${toSpot.name}`);
          continue;
        }

        console.log(`🚗 Calculating: ${fromSpot.name} → ${toSpot.name}`);

        try {
          // 4. Call OpenRouteService Directions API
          const response = await axios.post(
            ORS_URL,
            {
              coordinates: [
                [fromSpot.longitude, fromSpot.latitude],
                [toSpot.longitude, toSpot.latitude],
              ],
            },
            {
              headers: {
                Authorization: ORS_API_KEY,
                'Content-Type': 'application/json',
              },
            }
          );

          // 5. Extract distance and duration
          const { distance, duration } = response.data.routes[0].summary;

          // 6. Convert: distance (m) → km, duration (s) → minutes
          const distance_km = parseFloat((distance / 1000).toFixed(2));
          const travel_time_minutes = Math.round(duration / 60);

          console.log(`   📏 Distance: ${distance_km} km`);
          console.log(`   ⏱️  Travel Time: ${travel_time_minutes} min\n`);

          // 7. Add to batch list
          routesToCreate.push({
            fromSpotId: fromSpot.id,
            toSpotId: toSpot.id,
            distanceKm: distance_km,
            travelTimeMinutes: travel_time_minutes,
            travelMode: 'car',
          });

          // Respect API rate limits (Standard free tier is 40 requests/min for directions)
          await new Promise((resolve) => setTimeout(resolve, 1500)); 

        } catch (apiError) {
          logger.error(`❌ Error calculating route ${fromSpot.name} → ${toSpot.name}:`, apiError.response?.data || apiError.message);
          // Continue to next pair even if one fails
        }
      }
    }

    // 8. Batch database inserts
    if (routesToCreate.length > 0) {
      console.log(`💾 Saving ${routesToCreate.length} new routes to the database...`);
      await prisma.travelRoute.createMany({
        data: routesToCreate,
        skipDuplicates: true,
      });
      console.log('✅ Database updated successfully.');
    } else {
      console.log('✨ No new routes needed to be created.');
    }

    console.log('\n🏁 Routes generated successfully.');
  } catch (error) {
    logger.error('💥 Fatal error in generateRoutes script:', error);
  } finally {
    await prisma.$disconnect();
  }
}

generateRoutes();
