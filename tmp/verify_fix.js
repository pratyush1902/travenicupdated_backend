const itineraryService = require('../src/services/itinerary.service');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const spotId = '6c61d030-2f84-4c14-96e2-7abc11eb719a'; // Ward's Lake from diagnostic

async function verify() {
  try {
    console.log(`Checking if spot ${spotId} exists...`);
    const before = await prisma.itinerarySpot.findUnique({ where: { id: spotId } });
    console.log(`Exists before: ${!!before}`);

    if (!before) {
        console.log('Spot not found, trying another one from Day 1...');
        // Let's just try to find ANY spot in that trip's day 1
        const day1 = await prisma.itineraryDay.findFirst({
            where: { tripId: 'ec7bbc40-d888-47aa-8291-89cf4a409921', dayNumber: 1 },
            include: { slots: { include: { spots: true } } }
        });
        const anySpot = day1.slots.flatMap(s => s.spots)[0];
        if (anySpot) {
            console.log(`Found another spot: ${anySpot.id}`);
            await runDelete(anySpot.id);
        } else {
            console.log('No spots found at all.');
        }
    } else {
        await runDelete(spotId);
    }

  } catch (err) {
    console.error('Verification failed:', err);
  } finally {
    await prisma.$disconnect();
  }
}

async function runDelete(id) {
    console.log(`Calling removeBlock for ${id}...`);
    const result = await itineraryService.removeBlock(id);
    console.log('Result:', JSON.stringify(result, null, 2));

    const after = await prisma.itinerarySpot.findUnique({ where: { id } });
    console.log(`Exists after: ${!!after}`);
    
    if (!after) {
        console.log('✅ Fix verified: Legacy spot successfully removed via removeBlock endpoint logic.');
    } else {
        console.log('❌ Fix failed: Legacy spot still exists.');
    }
}

verify();
