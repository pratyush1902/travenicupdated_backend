const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function findAdmins() {
  const admins = await prisma.user.findMany({
    where: {
      role: 'ADMIN'
    },
    select: { email: true, role: true }
  });
  console.log(JSON.stringify(admins, null, 2));
  process.exit(0);
}

findAdmins();
