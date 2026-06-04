const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function check() {
  try {
    const users = await prisma.user.count();
    const states = await prisma.state.count();
    const destinations = await prisma.destination.count();
    const spots = await prisma.travelSpot.count();
    const activities = await prisma.activity.count();
    const trips = await prisma.trip.count();

    console.log('Database Status:');
    console.log(`- Users: ${users}`);
    console.log(`- States: ${states}`);
    console.log(`- Destinations: ${destinations}`);
    console.log(`- Spots: ${spots}`);
    console.log(`- Activities: ${activities}`);
    console.log(`- Trips: ${trips}`);
  } catch (err) {
    console.error(err);
  } finally {
    await prisma.$disconnect();
  }
}

check();
