const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { getNearbySpotsByCoords } = require('./src/controllers/travel.controller');

async function verify() {
  // Coordinates for Umiam Lake
  const lat = 25.6579;
  const lng = 91.8975;
  
  console.log('--- Test 1: Generic Nearby Search (Radius 10km) ---');
  const req1 = { query: { lat, lng, radius: 10 } };
  const res1 = {
    status: function(code) { this.statusCode = code; return this; },
    json: function(data) {
      console.log('Response Code:', this.statusCode || 200);
      console.log('Spots Found:', data.count);
      if (data.spots && data.spots.length > 0) {
        console.log('First 2 Spots:', data.spots.slice(0, 2).map(s => `${s.name} (${s.distance.toFixed(2)}km)`));
      }
    }
  };

  try {
    await getNearbySpotsByCoords(req1, res1);

    console.log('\n--- Test 2: Search with tripId exclusion ---');
    // Find a trip and its first spot to exclude it
    const trip = await prisma.trip.findFirst({
        include: { tripDays: { include: { itineraryItems: true } } }
    });

    if (trip) {
        const spotIdToExclude = trip.tripDays[0]?.itineraryItems[0]?.travelSpotId;
        if (spotIdToExclude) {
            console.log(`Excluding spot: ${spotIdToExclude}`);
            const req2 = { query: { lat, lng, radius: 50, tripId: trip.id } };
            const res2 = {
                status: function(code) { this.statusCode = code; return this; },
                json: function(data) {
                    const isExcluded = !data.spots.some(s => s.id === spotIdToExclude);
                    console.log('Spots Found:', data.count);
                    console.log('Spot Excluded Successfully:', isExcluded);
                }
            };
            await getNearbySpotsByCoords(req2, res2);
        }
    }

  } catch (err) {
    console.error('Test Failed:', err);
  } finally {
    await prisma.$disconnect();
  }
}

verify();
