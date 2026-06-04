const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function check() {
  try {
    const users = await prisma.user.findMany({ 
      include: { 
        _count: { select: { trips: true } } 
      } 
    });
    console.log('All Users and Trip Counts:');
    users.forEach(u => {
      console.log(`- ID: ${u.id}, Email: ${u.email}, Role: ${u.role}, Trips: ${u._count.trips}`);
    });
    
    const trips = await prisma.trip.findMany({ 
      take: 5,
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { email: true } } }
    });
    console.log('\nLatest 5 Trips:');
    trips.forEach(t => {
      console.log(`- ID: ${t.id}, Title: ${t.title}, User: ${t.user.email}, Status: ${t.status}`);
    });
  } catch (err) {
    console.error('Error:', err);
  } finally {
    await prisma.$disconnect();
  }
}

check();
