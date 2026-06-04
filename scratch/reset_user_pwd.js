const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const bcrypt = require('bcrypt');

async function run() {
  const email = 'kupratyush19@gmail.com';
  const hashedPwd = await bcrypt.hash('password123', 10);
  
  console.log('Resetting password for', email);
  try {
    const user = await prisma.user.update({
      where: { email },
      data: { passwordHash: hashedPwd }
    });
    console.log('Successfully updated user password:', user.email);
  } catch (err) {
    console.error('Failed to update user password:', err);
  } finally {
    await prisma.$disconnect();
  }
}

run();
