const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkTrips() {
  try {
    const tripCount = await prisma.trip.count();
    console.log('Total Trips in DB:', tripCount);

    const latestTrips = await prisma.trip.findMany({
      take: 10,
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { email: true } },
        destination: { select: { name: true } }
      }
    });

    console.log('Latest 10 Trips:');
    latestTrips.forEach(t => {
      console.log(`- ID: ${t.id}, Title: ${t.title}, User: ${t.user.email}, Status: ${t.status}, CreatedAt: ${t.createdAt}`);
    });

  } catch (err) {
    console.error('Error:', err);
  } finally {
    await prisma.$disconnect();
  }
}

checkTrips();
