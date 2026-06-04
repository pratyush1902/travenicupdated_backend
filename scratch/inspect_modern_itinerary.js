const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function run() {
  const tripId = 'fd8c9691-4a8c-417f-b1b9-539bd2dcaaf0';
  
  console.log('Fetching ItineraryDays for trip...');
  const days = await prisma.itineraryDay.findMany({
    where: { tripId },
    include: {
      newSlots: {
        include: {
          blocks: {
            include: {
              spot: true
            },
            orderBy: {
              orderIndex: 'asc'
            }
          }
        },
        orderBy: {
          position: 'asc'
        }
      }
    },
    orderBy: {
      dayNumber: 'asc'
    }
  });

  console.log('Itinerary Days & Modern Slots/Blocks Structure:');
  days.forEach(d => {
    console.log(`Day #${d.dayNumber} (ID: ${d.id}, Date: ${d.date}):`);
    d.newSlots.forEach(s => {
      console.log(`  Slot ${s.slotType} (Position: ${s.position}, ID: ${s.id}):`);
      s.blocks.forEach(b => {
        console.log(`    Block ID: ${b.id}`);
        console.log(`      Title: ${b.title}`);
        console.log(`      Type: ${b.blockType}`);
        console.log(`      SpotID: ${b.spotId}`);
        console.log(`      Spot Name: ${b.spot ? b.spot.name : 'null'}`);
        console.log(`      Time: ${b.startTime} - ${b.endTime}`);
        console.log(`      Duration: ${b.duration} mins`);
      });
    });
  });

  process.exit(0);
}

run();
