const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const tripId = 'ec7bbc40-d888-47aa-8291-89cf4a409921';

async function diagnose() {
  try {
    const trip = await prisma.trip.findUnique({
      where: { id: tripId },
      include: {
        itineraryDays: {
          include: {
            newSlots: {
               include: { blocks: true }
            },
            slots: {
               include: { 
                 spots: {
                   include: { spot: true }
                 }
               }
            }
          }
        }
      }
    });

    if (!trip) {
      console.log('Trip not found');
      return;
    }

    console.log(`Trip: ${trip.title}`);
    console.log(`Itinerary Days: ${trip.itineraryDays.length}`);

    trip.itineraryDays.forEach(day => {
      console.log(`\nDay ${day.dayNumber}:`);
      console.log(`  newSlots count: ${day.newSlots.length}`);
      day.newSlots.forEach(s => {
        console.log(`    Slot ${s.slotType} (Modern): ${s.blocks.length} blocks`);
      });

      console.log(`  slots count: ${day.slots.length}`);
      day.slots.forEach(s => {
        console.log(`    Slot ${s.slotType} (Legacy): ${s.spots.length} spots`);
        s.spots.forEach(spot => {
          console.log(`      Spot ID: ${spot.id} (${spot.spot.name})`);
        });
      });
    });

  } catch (err) {
    console.error(err);
  } finally {
    await prisma.$disconnect();
  }
}

diagnose();
