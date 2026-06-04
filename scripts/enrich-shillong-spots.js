const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function update() {
  const spots = [
    { slug: 'wards-lake', priorityScore: 7, recommendedVisitSlot: 'afternoon', entryFee: 10, openingTime: '08:30', closingTime: '17:30', tags: JSON.stringify(['lake', 'park', 'boating', 'nature']), type: 'nature' },
    { slug: 'laitlum-canyons', priorityScore: 10, recommendedVisitSlot: 'morning', entryFee: 0, openingTime: '06:00', closingTime: '18:00', tags: JSON.stringify(['canyon', 'trek', 'viewpoint', 'nature', 'panorama']), type: 'viewpoint' },
    { slug: 'elephant-falls', priorityScore: 9, recommendedVisitSlot: 'morning', entryFee: 20, openingTime: '09:00', closingTime: '17:00', tags: JSON.stringify(['waterfall', 'nature', 'photography']), type: 'nature' },
    { slug: 'umiam-lake', priorityScore: 9, recommendedVisitSlot: 'morning', entryFee: 20, openingTime: '06:00', closingTime: '18:00', tags: JSON.stringify(['lake', 'nature', 'scenic', 'boating']), type: 'nature' }
  ];

  for (const s of spots) {
    try {
      const { slug, ...data } = s;
      await prisma.travelSpot.update({ where: { slug }, data });
      console.log('✅ Updated spot:', slug);
    } catch(e) {
      console.log('⚠️  Skip spot:', s.slug, '-', e.message.slice(0, 80));
    }
  }

  console.log('\n🎉 Remaining spots updated!');
}

update()
  .catch(e => { console.error('Error:', e.message); process.exit(1); })
  .finally(() => prisma.$disconnect());
