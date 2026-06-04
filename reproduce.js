const { addSpotBlock } = require('./src/services/itinerary.service');
const prisma = require('./src/config/database');

async function test() {
  const slotId = 'e568f2fd-9d9b-4a27-a8e7-e6e07cfcccba';
  const spotId = '2435b133-931b-4a25-a113-59a66fbe61f5';
  
  try {
    console.log('Testing addSpotBlock...');
    const result = await addSpotBlock(slotId, spotId);
    console.log('Success:', JSON.stringify(result, null, 2));
  } catch (err) {
    console.error('FAILED ERROR:', err);
    if (err.meta) console.error('META:', err.meta);
    if (err.code) console.error('CODE:', err.code);
  } finally {
    await prisma.$disconnect();
    process.exit(0);
  }
}

test();
