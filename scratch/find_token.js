const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function findToken() {
  const token = await prisma.emailVerificationToken.findFirst({
    where: { email: 'test-verification@example.com' }
  });
  console.log(JSON.stringify(token));
  await prisma.$disconnect();
}

findToken();
