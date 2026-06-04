const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding minimal Meghalaya dataset for clustering test...');

  const state = await prisma.state.upsert({
    where: { name: 'Meghalaya' },
    update: {},
    create: { name: 'Meghalaya', code: 'ML', description: 'Abode of Clouds' }
  });

  const shillong = await prisma.destination.create({
    data: { name: 'Shillong', slug: 'shillong-' + Date.now(), stateId: state.id }
  });

  const sohra = await prisma.destination.create({
    data: { name: 'Sohra', slug: 'sohra-' + Date.now(), stateId: state.id }
  });

  const dawki = await prisma.destination.create({
    data: { name: 'Dawki', slug: 'dawki-' + Date.now(), stateId: state.id }
  });

  // Shillong Cluster (Center ~ 25.57, 91.88)
  await prisma.travelSpot.createMany({
    data: [
      { name: 'Umiam Lake', slug: 'umiam-' + Date.now(), latitude: 25.6579, longitude: 91.8975, destinationId: shillong.id, priorityScore: 9 },
      { name: "Ward's Lake", slug: 'wards-' + Date.now(), latitude: 25.5735, longitude: 91.8846, destinationId: shillong.id, priorityScore: 7 },
      { name: 'Police Bazaar', slug: 'pb-' + Date.now(), latitude: 25.5744, longitude: 91.8832, destinationId: shillong.id, priorityScore: 8 }
    ]
  });

  // Sohra Cluster (Center ~ 25.28, 91.70)
  await prisma.travelSpot.createMany({
    data: [
      { name: 'Nohkalikai Falls', slug: 'noh-' + Date.now(), latitude: 25.2750, longitude: 91.6864, destinationId: sohra.id, priorityScore: 10 },
      { name: 'Mawsmai Cave', slug: 'maw-' + Date.now(), latitude: 25.2928, longitude: 91.7165, destinationId: sohra.id, priorityScore: 6 }
    ]
  });

  // Dawki Cluster (Center ~ 25.18, 92.02)
  await prisma.travelSpot.create({
    data: { name: 'Dawki River', slug: 'dawki-' + Date.now(), latitude: 25.1863, longitude: 92.0215, destinationId: dawki.id, priorityScore: 9 }
  });

  console.log('✅ Minimal Meghalaya dataset seeded!');
}

main().catch(console.error).finally(() => prisma.$disconnect());
