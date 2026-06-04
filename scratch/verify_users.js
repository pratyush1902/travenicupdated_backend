const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  try {
    const unverifiedUsers = await prisma.user.findMany({
      where: { isVerified: false }
    });

    if (unverifiedUsers.length === 0) {
      console.log('✅ No unverified users found in the database.');
      return;
    }

    console.log(`🔍 Found ${unverifiedUsers.length} unverified user(s):`);
    unverifiedUsers.forEach(u => {
      console.log(` - Name: ${u.fullName}, Email: ${u.email}`);
    });

    const result = await prisma.user.updateMany({
      where: { isVerified: false },
      data: { isVerified: true }
    });

    console.log(`\n🎉 Successfully verified ${result.count} user(s)!`);
  } catch (error) {
    console.error('❌ Error verifying users:', error);
  } finally {
    await prisma.$disconnect();
  }
}

main();
