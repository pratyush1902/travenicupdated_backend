const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function verifyState() {
  const user = await prisma.user.findUnique({
    where: { email: 'test-verification@example.com' }
  });
  const token = await prisma.emailVerificationToken.findFirst({
    where: { email: 'test-verification@example.com' }
  });
  console.log(JSON.stringify({ user, token }));
  await prisma.$disconnect();
}

verifyState();
