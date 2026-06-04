const prisma = require('../src/config/database');

async function main() {
  const tripId = 'd9b46585-3641-416a-b8fe-41357a826054';
  
  // 1. Fetch itinerary days
  const itineraryDays = await prisma.itineraryDay.findMany({
    where: { tripId },
    orderBy: { dayNumber: 'asc' },
    include: {
      destination: true,
      newSlots: {
        orderBy: { position: 'asc' },
        include: {
          blocks: {
            orderBy: { orderIndex: 'asc' },
            include: {
              spot: {
                include: { destination: true }
              }
            }
          }
        }
      }
    }
  });

  console.log(`=== Trip ID: ${tripId} Verification ===\n`);

  for (const day of itineraryDays) {
    console.log(`Day ${day.dayNumber}:`);
    console.log(`- Date: ${day.date.toISOString().split('T')[0]}`);
    console.log(`- Day Destination: ${day.destination?.name} (ID: ${day.destinationId})`);
    
    console.log(`- Slots (${day.newSlots.length}):`);
    for (const slot of day.newSlots) {
      console.log(`  * [Slot] Type: ${slot.slotType}, Time: ${slot.startTime} - ${slot.endTime}`);
      console.log(`  * Blocks (${slot.blocks.length}):`);
      for (const block of slot.blocks) {
        if (block.blockType === 'SPOT') {
          console.log(`    - [SPOT] Title: "${block.title}", Duration: ${block.duration}m, Spot Destination: ${block.spot?.destination?.name || 'N/A'}`);
        } else if (block.blockType === 'TRAVEL') {
          console.log(`    - [TRAVEL] Title: "${block.title}", Time: ${block.travelTimeMinutes}m, Distance: ${block.distanceKm}km, Travel Type: ${block.travelType}`);
        } else {
          console.log(`    - [${block.blockType}] Title: "${block.title}"`);
        }
      }
    }
    console.log('------------------------------------\n');
  }
}

main()
  .catch(err => {
    console.error('Error verifying:', err);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
