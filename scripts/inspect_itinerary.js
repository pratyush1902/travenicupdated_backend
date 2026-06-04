const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  try {
    console.log('--- SLOTS ---');
    const slots = await prisma.$queryRawUnsafe('SELECT * FROM slots');
    console.log(JSON.stringify(slots, null, 2));

    console.log('\n--- BLOCKS ---');
    const blocks = await prisma.$queryRawUnsafe('SELECT * FROM blocks');
    console.log(JSON.stringify(blocks, null, 2));
  } catch (e) {
    console.error('Query failed:', e.message);
  } finally {
    await prisma.$disconnect();
  }
}

main();
