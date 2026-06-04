const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function check() {
  const dayId = '4893a22e-919b-48e0-866c-31cb25bca130';
  const slots = await prisma.slot.findMany({
    where: { dayId },
    orderBy: { position: 'asc' },
    include: {
      blocks: {
        orderBy: { orderIndex: 'asc' }
      }
    }
  });

  console.log(`Verification for Day: ${dayId}`);
  for (const slot of slots) {
    console.log(`\nSlot: ${slot.slotType} (${slot.startTime} - ${slot.endTime})`);
    if (slot.blocks.length === 0) {
      console.log('  No blocks found.');
      continue;
    }
    slot.blocks.forEach(b => {
      console.log(`  [${b.orderIndex}] ${b.blockType.padEnd(7)} | ${b.startTime.padEnd(5)} - ${b.endTime.padEnd(5)} | ${b.title}`);
    });
  }
}

check().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
