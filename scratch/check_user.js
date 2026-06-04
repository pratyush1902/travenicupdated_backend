const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function check() {
  const user = await prisma.user.findFirst({
    where: { email: 'test@travenic.com' },
    include: {
      _count: {
        select: { trips: true }
      }
    }
  });

  console.log('User Details:', JSON.stringify({
    id: user.id,
    email: user.email,
    plan: user.plan,
    extraItinerarySlots: user.extraItinerarySlots,
    activeTripCount: user.activeTripCount,
    tripsCount: user._count.trips
  }, null, 2));

  const trips = await prisma.trip.findMany({
    where: { userId: user.id },
    select: { id: true, title: true, status: true }
  });

  console.log('Trips:', JSON.stringify(trips, null, 2));

  await prisma.$disconnect();
}

check();
