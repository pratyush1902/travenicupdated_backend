const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const destinations = await prisma.destination.findMany({
    include: {
      travelSpots: true
    }
  });

  for (const dest of destinations) {
    console.log(`📍 Destination: ${dest.name} (ID: ${dest.id}, Slug: ${dest.slug})`);
    console.log(`   Total spots in database: ${dest.travelSpots.length}`);
    for (const spot of dest.travelSpots) {
      console.log(`   - [${spot.type}] ${spot.name} (Priority: ${spot.priorityScore}, Duration: ${spot.visitDurationMinutes}m, Tags: ${spot.tags})`);
    }
    console.log();
  }

  await prisma.$disconnect();
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
