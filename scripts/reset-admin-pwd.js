const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');
const prisma = new PrismaClient();

async function resetAdmin() {
  const email = 'admin@travenic.com';
  const password = 'admin123';
  const passwordHash = await bcrypt.hash(password, 12);
  
  await prisma.user.upsert({
    where: { email },
    update: {
      passwordHash,
      role: 'ADMIN',
      isVerified: true
    },
    create: {
      fullName: 'Travenic Admin',
      email,
      passwordHash,
      role: 'ADMIN',
      plan: 'PRO',
      isVerified: true
    }
  });

  console.log('✅ Admin user reset/created successfully.');
  console.log('Email:', email);
  console.log('Password:', password);
}

resetAdmin()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
