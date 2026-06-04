const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
prisma.travelSpot.findMany({
  where: { destination: { slug: 'shillong' } },
  select: { slug: true, name: true }
}).then(r => console.log(JSON.stringify(r, null, 2))).finally(() => prisma.$disconnect());
