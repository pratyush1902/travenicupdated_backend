const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function check() {
  const users = await prisma.user.findMany({
    include: {
      _count: {
        select: { trips: true }
      }
    }
  });

  console.log('User Quota Status:');
  users.forEach(u => {
    const extraSlots = u.extraItinerarySlots || 0;
    const allowed = u.plan === 'PRO' ? 'Unlimited' : (1 + extraSlots);
    const count = u._count.trips;
    const limitReached = u.plan !== 'PRO' && count >= allowed;
    console.log(`- ${u.email}: Plan=${u.plan}, ExtraSlots=${extraSlots}, Allowed=${allowed}, CurrentTrips=${count}, LimitReached=${limitReached}`);
  });
  
  process.exit(0);
}

check();
