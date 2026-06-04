const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { recalculateDayRoutes } = require('./src/services/itinerary.service');

async function main() {
  console.log('🧪 Testing Cross-Slot Travel & Inter-Destination Classification...');

  // 1. Find Shillong and Jaipur
  const shillong = await prisma.destination.findFirst({ where: { name: 'Shillong' } });
  const jaipur = await prisma.destination.findFirst({ where: { name: 'Jaipur' } });
  
  if (!shillong || !jaipur) {
    console.error('DESTINATIONS NOT FOUND.');
    return;
  }

  // 2. Find a spot in each
  const shillongSpot = await prisma.travelSpot.findFirst({ where: { destinationId: shillong.id } });
  const jaipurSpot = await prisma.travelSpot.findFirst({ where: { destinationId: jaipur.id } });

  // 3. Create a test trip and day
  const user = await prisma.user.findFirst();
  const trip = await prisma.trip.create({
    data: {
      title: 'Multicity Test',
      startDate: new Date(),
      endDate: new Date(),
      userId: user.id,
      destinationId: shillong.id
    }
  });

  const day = await prisma.itineraryDay.create({
    data: {
      tripId: trip.id,
      dayNumber: 1,
      date: new Date(),
      destinationId: shillong.id
    }
  });

  // 4. Create two slots (MORNING and AFTERNOON)
  const morningSlot = await prisma.slot.create({
    data: { dayId: day.id, slotType: 'MORNING', startTime: '08:00', endTime: '12:00', position: 1 }
  });
  const afternoonSlot = await prisma.slot.create({
    data: { dayId: day.id, slotType: 'AFTERNOON', startTime: '13:00', endTime: '17:00', position: 2 }
  });

  // 5. Add one spot to each
  await prisma.block.create({
    data: { slotId: morningSlot.id, blockType: 'SPOT', spotId: shillongSpot.id, title: shillongSpot.name, orderIndex: 1, duration: 60 }
  });
  await prisma.block.create({
    data: { slotId: afternoonSlot.id, blockType: 'SPOT', spotId: jaipurSpot.id, title: jaipurSpot.name, orderIndex: 1, duration: 60 }
  });

  // 6. Recalculate
  console.log('Recalculating routes...');
  await recalculateDayRoutes(day.id);

  // 7. Verify result
  const blocks = await prisma.block.findMany({
    where: { slotId: afternoonSlot.id },
    orderBy: { orderIndex: 'asc' }
  });

  console.log('Afternoon Slot Blocks:');
  console.log(JSON.stringify(blocks.map(b => ({ type: b.blockType, title: b.title, travelType: b.travelType })), null, 2));

  const travelBlock = blocks.find(b => b.blockType === 'TRAVEL');
  if (travelBlock && travelBlock.travelType === 'inter_destination') {
    console.log('✅ SUCCESS: Inter-destination travel correctly identified across slots!');
  } else {
    console.error('❌ FAILURE: Inter-destination travel NOT found or incorrectly labeled.');
  }

  // Cleanup optional
}

main().catch(console.error).finally(() => prisma.$disconnect());
