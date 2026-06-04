const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkTransport() {
  const spots = await prisma.travelSpot.findMany({
    where: { localTransportInfo: { not: null } },
    select: { name: true, localTransportInfo: true }
  });
  console.log('Spots with transport info:', spots.length);
  console.log(JSON.stringify(spots, null, 2));
  process.exit(0);
}

checkTransport();
