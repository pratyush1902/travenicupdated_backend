const prisma = require('../src/config/database');
const bcrypt = require('bcrypt');

async function seedUser() {
  const passwordHash = await bcrypt.hash('password123', 10);
  const user = await prisma.user.upsert({
    where: { email: 'test@travenic.com' },
    update: {},
    create: {
      fullName: 'Test Traveler',
      email: 'test@travenic.com',
      passwordHash: passwordHash,
      role: 'TRAVELER',
      plan: 'PRO', // Pro to avoid limits
    }
  });
  console.log('✅ Test user created:', user.email);
}

seedUser()
  .catch(e => console.error(e))
  .finally(() => prisma.$disconnect());
