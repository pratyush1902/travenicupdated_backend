const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  try {
    const lastLog = await prisma.aIGenerationLog.findFirst({
      orderBy: { createdAt: 'desc' }
    });
    console.log('Last AI Generation Log:');
    console.log(JSON.stringify(lastLog, null, 2));
  } catch (error) {
    console.error('Error querying log:', error);
  } finally {
    await prisma.$disconnect();
  }
}

main();
