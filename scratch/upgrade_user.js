const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const email = 'test@travenic.com';
  
  // Find the user first to make sure they exist, if not create them
  let user = await prisma.user.findUnique({ where: { email } });
  
  if (!user) {
    const bcrypt = require('bcrypt');
    const passwordHash = await bcrypt.hash('password123', 12);
    user = await prisma.user.create({
      data: {
        fullName: 'Test Traveler',
        email,
        passwordHash,
        role: 'TRAVELER',
        plan: 'PRO',
        isVerified: true
      }
    });
  } else {
    user = await prisma.user.update({
      where: { email },
      data: { plan: 'PRO' }
    });
  }
  
  console.log(`\n🎉 User ${user.email} is active on the PRO (Premium) plan!`);
  console.log(`👤 Name: ${user.fullName}`);
  console.log(`📧 Email: ${user.email}`);
  console.log(`🔑 Password: password123`);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
