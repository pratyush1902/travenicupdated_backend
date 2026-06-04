const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function findTrip() {
  const day = await prisma.itineraryDay.findFirst({
    include: { trip: true }
  });
  if (day) {
    console.log(`TRIP_ID: ${day.tripId}`);
    console.log(`DAY_NUMBER: ${day.dayNumber}`);
  } else {
    console.log("No trips found.");
  }
  process.exit(0);
}

findTrip();
