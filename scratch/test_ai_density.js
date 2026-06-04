require('dotenv').config({ path: 'd:/TravenicV1/travenic-backend/.env' });
const { generateSmartItinerary } = require('../src/services/ai.service');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function run() {
  console.log('🧪 Running AI density test...');
  try {
    const dest = await prisma.destination.findFirst({ where: { slug: 'shillong' } });
    if (!dest) {
      console.error('Shillong destination not found.');
      return;
    }
    const spots = await prisma.travelSpot.findMany({
      where: { destinationId: dest.id },
      select: {
        id: true,
        name: true,
        type: true,
        visitDurationMinutes: true,
        recommendedVisitSlot: true,
        priorityScore: true,
        openingTime: true,
        closingTime: true,
        tags: true,
        aiSummary: true,
        destinationId: true,
      }
    });

    console.log(`Found ${spots.length} spots in Shillong.`);

    for (const style of ['Relaxed', 'Balanced', 'Packed']) {
      console.log(`\n============================ Style: ${style} ============================`);
      const result = await generateSmartItinerary({
        tripLength: 1,
        travelStyle: style,
        travelType: 'Adventure, Nature',
        spots,
        startDate: '2026-12-15',
        travelerCount: 1
      });

      console.log(JSON.stringify(result.itinerary[0]?.slots, null, 2));
    }
  } catch (error) {
    console.error('Error during AI test:', error);
  } finally {
    await prisma.$disconnect();
  }
}

run();
