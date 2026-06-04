const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function check() {
  try {
    const users = await prisma.user.findMany({ select: { id: true, email: true, role: true } });
    console.log('Users:', JSON.stringify(users, null, 2));
    
    const trips = await prisma.trip.findMany({ 
      include: { 
        user: { select: { email: true } },
        destination: { select: { name: true } }
      } 
    });
    console.log('Trips:', JSON.stringify(trips.map(t => ({ 
      id: t.id, 
      title: t.title, 
      userEmail: t.user.email, 
      userId: t.userId, 
      status: t.status,
      dest: t.destination.name
    })), null, 2));
  } catch (err) {
    console.error('Error:', err);
  } finally {
    await prisma.$disconnect();
  }
}

check();
