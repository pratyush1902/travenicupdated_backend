const { addSpotBlock } = require('../src/services/itinerary.service');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function test() {
  const slotId = 'cbf510fa-c278-415c-b74e-4b9479572c4d';
  const spotId = 'd25d5d9b-c712-40fb-9774-d770a14f098c';

  console.log('--- Testing Add First Spot ---');
  const result1 = await addSpotBlock(slotId, spotId);
  console.log('Result 1 (Blocks Count):', result1.blocks.length);
  const block1 = result1.blocks[0];
  console.log('Block 1 Start:', block1.startTime, 'End:', block1.endTime);

  console.log('\n--- Testing Add Second Spot ---');
  const result2 = await addSpotBlock(slotId, spotId);
  console.log('Result 2 (Blocks Count):', result2.blocks.length);
  const block2 = result2.blocks[1];
  console.log('Block 2 Start:', block2.startTime, 'End:', block2.endTime);
}

test().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
