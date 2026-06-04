const prisma = require('../src/config/database');
const { migrateDayToModern, recalculateDayRoutes } = require('../src/services/itinerary.service');

async function main() {
  const tripId = 'd9b46585-3641-416a-b8fe-41357a826054';
  console.log(`Fixing itinerary for trip: ${tripId}`);

  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      itineraryDays: {
        orderBy: { dayNumber: 'asc' },
        include: {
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
    console.error('Trip not found in database!');
    return;
  }

  console.log(`Found trip: ${trip.title} with ${trip.itineraryDays.length} itinerary days.`);

  // Find Day 3
  const day3 = trip.itineraryDays.find(d => d.dayNumber === 3);
  if (day3) {
    console.log(`Day 3 currently has destinationId: ${day3.destinationId}`);
    
    // Find destination for Day 3 by looking up its spot's destination ID
    let sohraDestId = null;
    const day3Spots = day3.slots.flatMap(s => s.spots);
    console.log(`Day 3 has spots:`, day3Spots.map(s => s.spot.name));
    
    if (day3Spots.length > 0) {
      sohraDestId = day3Spots[0].spot.destinationId;
      console.log(`Setting Day 3 destinationId to spot's destinationId: ${sohraDestId}`);
    } else {
      // Look up "Rainbow Falls" or "Arwah Cave" as a fallback
      const rainbowFalls = await prisma.travelSpot.findFirst({
        where: { name: { contains: 'Rainbow Falls', mode: 'insensitive' } }
      });
      if (rainbowFalls) {
        sohraDestId = rainbowFalls.destinationId;
        console.log(`Found Rainbow Falls in DB, setting Day 3 destinationId to: ${sohraDestId}`);
      }
    }

    if (sohraDestId) {
      await prisma.itineraryDay.update({
        where: { id: day3.id },
        data: { destinationId: sohraDestId }
      });
      console.log('Successfully updated Day 3 destinationId.');
    } else {
      console.warn('Could not determine Sohra destination ID.');
    }
  } else {
    console.warn('Day 3 itinerary day not found.');
  }

  // Now, migrate all days to modern and recalculate their routes!
  for (const day of trip.itineraryDays) {
    console.log(`\n--- Migrating & Recalculating Day ${day.dayNumber} (ID: ${day.id}) ---`);
    
    // Clean up any existing Slots/Blocks in the modern database for this day to avoid duplicate slots/blocks issues during migration
    await prisma.block.deleteMany({
      where: { slot: { dayId: day.id } }
    });
    await prisma.slot.deleteMany({
      where: { dayId: day.id }
    });
    
    console.log(`Cleared existing slots and blocks for Day ${day.dayNumber}.`);

    console.log(`Migrating Day ${day.dayNumber} to modern slot/block structure...`);
    await migrateDayToModern(day.id);
    
    console.log(`Recalculating routing / travel times for Day ${day.dayNumber}...`);
    await recalculateDayRoutes(day.id);
  }

  console.log('\nAll done! Trip itinerary successfully fixed and upgraded to modern blocks.');
}

main()
  .catch(err => {
    console.error('Error in fix script:', err);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
