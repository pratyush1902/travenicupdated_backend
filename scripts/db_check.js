const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  try {
    const states = await prisma.state.findMany();
    console.log('States in DB:', states.map(s => s.name));
    const spots = await prisma.travelSpot.findMany({ take: 5 });
    console.log('Sample Spots:', spots.map(s => s.name));
  } catch (error) {
    console.error('DB Check Error:', error);
  } finally {
    await prisma.$disconnect();
  }
}

main();
