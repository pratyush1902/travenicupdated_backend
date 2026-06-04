const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
async function cleanTrips() {
  const user = await prisma.user.findUnique({ where: { email: 'test@travenic.com' } });
  if (user) {
    const deleted = await prisma.trip.deleteMany({ where: { userId: user.id } });
    console.log('Deleted trips:', deleted.count);
  } else {
    console.log('User not found');
  }
}
cleanTrips().catch(e => console.error(e)).finally(() => prisma.$disconnect());
