const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { getNearbySpotsByCoords } = require('./src/controllers/travel.controller');

async function verify() {
  const lat = 25.6579;
  const lng = 91.8975;
  
  try {
    const trip = await prisma.trip.findFirst({
        include: { tripDays: { include: { itineraryItems: true } } }
    });

    if (!trip) {
        console.log('No trips found to test exclusion.');
        return;
    }

    const spotIdToExclude = trip.tripDays[0]?.itineraryItems[0]?.travelSpotId;
    if (!spotIdToExclude) {
        console.log('Trip has no spots in itineraryItems. Searching in blocks...');
        const block = await prisma.block.findFirst({
            where: { slot: { day: { tripId: trip.id } } },
            select: { spotId: true }
        });
        if (block?.spotId) {
            testExclusion(trip.id, block.spotId, lat, lng);
        } else {
            console.log('No spots found in trip to test exclusion.');
        }
    } else {
        await testExclusion(trip.id, spotIdToExclude, lat, lng);
    }

  } catch (err) {
    console.error('Prisma Error:', err);
  } finally {
    await prisma.$disconnect();
  }
}

async function testExclusion(tripId, spotId, lat, lng) {
    console.log(`Testing Trip: ${tripId}`);
    console.log(`Spot to Exclude (already in trip): ${spotId}`);

    const req = { query: { lat, lng, radius: 100, tripId } };
    const res = {
        status: function() { return this; },
        json: function(data) {
            const index = data.spots.findIndex(s => s.id === spotId);
            console.log('Total Spots Found:', data.count);
            console.log('Is the excluded spot present in results?', index !== -1);
            if (index !== -1) {
                console.log('FAILED: Spot was not excluded.');
            } else {
                console.log('SUCCESS: Spot was correctly excluded.');
            }
        }
    };
    await getNearbySpotsByCoords(req, res);
}

verify();
