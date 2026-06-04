const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const tripId = 'fd8c9691-4a8c-417f-b1b9-539bd2dcaaf0';
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      startDetails: true,
      itineraryDays: {
        include: {
          newSlots: {
            orderBy: { position: 'asc' },
            include: {
              blocks: {
                orderBy: { orderIndex: 'asc' },
                include: { spot: true }
              }
            }
          }
        }
      }
    }
  });

  console.log('=== TRIP ===');
  console.log('Title:', trip.title);
  console.log('Start Details:', trip.startDetails);
  
  for (const day of trip.itineraryDays) {
    console.log(`\n=== DAY ${day.dayNumber} (ID: ${day.id}) ===`);
    for (const slot of day.newSlots) {
      console.log(`  Slot ${slot.slotType} (ID: ${slot.id}):`);
      for (const block of slot.blocks) {
        console.log(`    Block Type: ${block.blockType}, Title: ${block.title}, Start: ${block.startTime}, End: ${block.endTime}, Duration: ${block.duration}, Order: ${block.orderIndex}, SpotID: ${block.spotId}`);
        if (block.metadata) {
          console.log(`      Metadata:`, JSON.stringify(block.metadata));
        }
      }
    }
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
