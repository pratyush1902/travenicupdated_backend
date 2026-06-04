const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('🧪 Verifying API Response Data Structure...');

  // 1. Find a TRAVEL block
  const travelBlock = await prisma.block.findFirst({
    where: { blockType: 'TRAVEL' },
    include: {
      fromSpot: {
        select: {
          destination: { select: { name: true } }
        }
      },
      toSpot: {
        select: {
          destination: { select: { name: true } }
        }
      }
    }
  });

  if (!travelBlock) {
    console.error('No TRAVEL blocks found in database. Run test_cross_slot_travel.js first.');
    return;
  }

  console.log('Travel Block Found:');
  console.log({
    id: travelBlock.id,
    travel_type: travelBlock.travelType,
    from: travelBlock.fromSpot?.destination?.name,
    to: travelBlock.toSpot?.destination?.name
  });

  if (travelBlock.travelType && travelBlock.fromSpot?.destination?.name && travelBlock.toSpot?.destination?.name) {
    console.log('✅ SUCCESS: API data requirements (travel_type, from city, to city) are satisfied in the data model!');
  } else {
    console.warn('⚠️ WARNING: Some fields are missing. This is normal if fromSpot/toSpot are null, but for inter_destination they should be present.');
    console.log('travel_type:', travelBlock.travelType);
    console.log('from_dest:', travelBlock.fromSpot?.destination?.name);
    console.log('to_dest:', travelBlock.toSpot?.destination?.name);
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
