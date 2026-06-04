const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('Starting travel type migration...');
  
  const travelBlocks = await prisma.block.findMany({
    where: { blockType: 'TRAVEL' },
    include: {
      fromSpot: true,
      toSpot: true
    }
  });

  console.log(`Found ${travelBlocks.length} travel blocks to migrate.`);

  let updatedCount = 0;
  for (const block of travelBlocks) {
    if (block.fromSpot && block.toSpot) {
      const travelType = block.fromSpot.destinationId !== block.toSpot.destinationId 
        ? 'inter_destination' 
        : 'intra_destination';
      
      await prisma.block.update({
        where: { id: block.id },
        data: { travelType }
      });
      updatedCount++;
    }
  }

  console.log(`Migration complete. Updated ${updatedCount} blocks.`);
}

main()
  .catch(e => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
