const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');
const prisma = new PrismaClient();

async function createAdmin() {
  const email = 'admin@travenic.com';
  const password = 'admin123';
  
  const existing = await prisma.user.findUnique({
    where: { email }
  });

  if (existing) {
    console.log('Admin user already exists.');
    // Ensure it has ADMIN role
    if (existing.role !== 'ADMIN') {
      await prisma.user.update({
        where: { id: existing.id },
        data: { role: 'ADMIN' }
      });
      console.log('Updated existing user to ADMIN role.');
    }
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  
  await prisma.user.create({
    data: {
      fullName: 'Travenic Admin',
      email,
      passwordHash,
      role: 'ADMIN',
      plan: 'PRO',
      isVerified: true
    }
  });

  console.log('✅ Admin user created successfully.');
  console.log('Email:', email);
  console.log('Password:', password);
}

createAdmin()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
