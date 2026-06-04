const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const aiService = require('../src/services/ai.service.js');
async function test() {
  const allSpots = await prisma.travelSpot.findMany({
    where: { destination: { slug: 'jaipur' } },
    orderBy: { priorityScore: 'desc' },
  });
  
  const streamParams = {
    tripLength: 3,
    travelStyle: 'Balanced',
    travelType: 'Adventure',
    startDate: '2026-12-15',
    travelerCount: 2,
    userId: null,
    isMultiDest: false,
    spots: allSpots
  };
  
  try {
    const result = await aiService.generateItineraryStream(streamParams, (delta) => {
      // process.stdout.write(delta);
    });
    console.log('\n\n--- DONE ---');
    console.log(result.itinerary?.length);
  } catch (e) {
    console.error('ERROR:', e.message);
  }
}
test().finally(() => prisma.$disconnect());
