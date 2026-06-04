const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function run() {
  try {
    const trips = await prisma.trip.findMany({
      include: {
        itineraryDays: {
          include: {
            newSlots: {
              include: {
                blocks: true
              }
            }
          }
        }
      }
    });
    
    console.log(`📋 Total trips in database: ${trips.length}`);
    trips.forEach(trip => {
      console.log(`\n✈️ Trip: "${trip.title}" (ID: ${trip.id})`);
      let travelCount = 0;
      trip.itineraryDays.forEach(day => {
        day.newSlots.forEach(slot => {
          slot.blocks.forEach(block => {
            if (block.blockType === 'TRAVEL') {
              console.log(`  - Day ${day.dayNumber}: [TRAVEL] "${block.title}" (Type: ${block.travelType}, From: ${block.metadata?.fromCity || block.fromSpotId}, To: ${block.metadata?.toCity || block.toSpotId})`);
              travelCount++;
            }
          });
        });
      });
      if (travelCount === 0) {
        console.log(`  (No travel blocks found)`);
      }
    });
  } catch (err) {
    console.error(err);
  } finally {
    await prisma.$disconnect();
  }
}

run();
