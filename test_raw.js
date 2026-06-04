const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function testRaw() {
  try {
    const slotId = '7b662142-23b7-425f-adcc-2c0010fc372a';
    const spotId = '092e02f2-f8c6-43e4-8f2c-569d0d357065';
    
    console.log('Attempting exact case-sensitive raw insert...');
    // updatedAt is mixed case "updatedAt" in DB according to inspect_db
    const result = await prisma.$executeRaw`
      INSERT INTO "blocks" ("id", "slot_id", "block_type", "spot_id", "title", "start_time", "end_time", "duration", "order_index", "updatedAt")
      VALUES (gen_random_uuid(), ${slotId}, 'SPOT', ${spotId}, 'Raw Test 4', '10:00', '11:00', 60, 99, NOW())
    `;
    console.log('Raw insert result:', result);
  } catch (error) {
    console.error('RAW ERROR:', error);
  } finally {
    await prisma.$disconnect();
  }
}

testRaw();
