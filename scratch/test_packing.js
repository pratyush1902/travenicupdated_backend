const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { generateSmartItinerary } = require('../src/services/itineraryGenerator');

async function main() {
  const user = await prisma.user.findFirst({
    where: { email: 'test@travenic.com' }
  });
  const destShillong = await prisma.destination.findFirst({ where: { slug: 'shillong' } });
  const destCherrapunji = await prisma.destination.findFirst({ where: { slug: 'cherrapunji' } });

  // Create a balanced test trip
  const trip = await prisma.trip.create({
    data: {
      title: 'Cherrapunji Packing Test (Balanced)',
      startDate: new Date('2026-12-10T09:00:00.000Z'),
      endDate: new Date('2026-12-12T18:00:00.000Z'),
      travelStyle: 'balanced',
      travelType: 'Nature',
      userId: user.id,
      destinationId: destCherrapunji.id,
      status: 'DRAFT',
      destinations: {
        create: [
          { destinationId: destCherrapunji.id, orderIndex: 0 }
        ]
      }
    }
  });

  console.log(`🚀 Created test trip: ${trip.id}`);
  
  try {
    const itineraryDays = await generateSmartItinerary(trip.id);
    console.log(`Generated ${itineraryDays.length} days`);
    for (const day of itineraryDays) {
      console.log(`📅 Day ${day.dayNumber}:`);
      const slots = await prisma.slot.findMany({
        where: { dayId: day.id },
        include: { blocks: { include: { spot: true } } }
      });
      for (const slot of slots) {
        console.log(`  Slot [${slot.slotType}]:`);
        for (const block of slot.blocks) {
          console.log(`    - [${block.blockType}] ${block.title} (${block.startTime} - ${block.endTime})`);
        }
      }
    }
  } catch (err) {
    console.error(err);
  } finally {
    // clean up
    await prisma.trip.delete({ where: { id: trip.id } });
  }

  await prisma.$disconnect();
}

main();
