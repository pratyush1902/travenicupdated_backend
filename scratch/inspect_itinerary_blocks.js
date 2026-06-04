const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function run() {
  const tripId = 'fd8c9691-4a8c-417f-b1b9-539bd2dcaaf0';
  
  console.log('Fetching TripDays for trip...');
  const days = await prisma.tripDay.findMany({
    where: { tripId },
    include: {
      itineraryItems: {
        include: {
          travelSpot: true,
          activity: true
        },
        orderBy: {
          orderIndex: 'asc'
        }
      }
    },
    orderBy: {
      dayNumber: 'asc'
    }
  });

  console.log('Trip Days & Itinerary Items Structure:');
  days.forEach(d => {
    console.log(`Day #${d.dayNumber} (ID: ${d.id}, Date: ${d.date}):`);
    d.itineraryItems.forEach(item => {
      console.log(`  ItineraryItem ID: ${item.id}`);
      console.log(`    OrderIndex: ${item.orderIndex}`);
      console.log(`    Time Slot: ${item.startTime} - ${item.endTime}`);
      console.log(`    Spot: ${item.travelSpot ? item.travelSpot.name : 'null'}`);
      console.log(`    Activity: ${item.activity ? item.activity.name : 'null'} (ID: ${item.activityId})`);
    });
  });

  process.exit(0);
}

run();
