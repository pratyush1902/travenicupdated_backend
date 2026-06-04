const { recalculateDayRoutes } = require('../src/services/itinerary.service');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const dayId = '79f0eda9-2df0-473f-a5c4-42533a48b148';
  console.log('Triggering route recalculation for Day ID:', dayId);
  const results = await recalculateDayRoutes(dayId);
  console.log('Recalculation results:', results);
}

main().catch(console.error).finally(() => prisma.$disconnect());
