const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function findTestUser() {
  const users = await prisma.user.findMany({
    where: {
      plan: 'FREE'
    },
    include: {
      _count: {
        select: { trips: true }
      }
    },
    take: 5
  });

  console.log('Free Users:');
  users.forEach(u => {
    console.log(`- ${u.fullName} (${u.email}): ${u._count.trips} trips, ${u.extraItinerarySlots} extra slots`);
  });

  await prisma.$disconnect();
}

findTestUser();
