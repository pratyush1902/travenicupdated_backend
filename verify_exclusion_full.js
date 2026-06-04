const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { getNearbySpotsByCoords } = require('./src/controllers/travel.controller');

async function verify() {
  try {
    // 1. Find a spot and a user
    const spot = await prisma.travelSpot.findFirst();
    const user = await prisma.user.findFirst();
    const destination = await prisma.destination.findFirst();

    if (!spot || !user || !destination) {
      console.log('Insufficient data for testing.');
      return;
    }

    console.log(`Using Spot: ${spot.name} (${spot.id})`);

    // 2. Create a temporary trip and add the spot
    const trip = await prisma.trip.create({
      data: {
        title: 'Test Exclusion Trip',
        startDate: new Date(),
        endDate: new Date(),
        userId: user.id,
        destinationId: destination.id,
        tripDays: {
          create: {
            dayNumber: 1,
            date: new Date(),
            itineraryItems: {
              create: {
                orderIndex: 0,
                travelSpotId: spot.id
              }
            }
          }
        }
      }
    });

    console.log(`Created Trip: ${trip.id}`);

    // 3. Test Exclusion
    const req = { 
        query: { 
            lat: spot.latitude, 
            lng: spot.longitude, 
            radius: 10, 
            tripId: trip.id 
        } 
    };
    
    const res = {
        status: function() { return this; },
        json: function(data) {
            const index = data.spots.findIndex(s => s.id === spot.id);
            console.log('Total Spots Found:', data.count);
            if (index === -1) {
                console.log('SUCCESS: Spot was correctly excluded from its own trip.');
            } else {
                console.log('FAILED: Spot was NOT excluded.');
            }
        }
    };

    await getNearbySpotsByCoords(req, res);

    // 4. Cleanup
    await prisma.trip.delete({ where: { id: trip.id } });
    console.log('Test Trip Cleaned Up.');

  } catch (err) {
    console.error('Test Error:', err);
  } finally {
    await prisma.$disconnect();
  }
}

verify();
