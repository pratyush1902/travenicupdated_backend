const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function update() {
  const jaipur = await prisma.destination.findFirst({ where: { slug: 'jaipur' } });
  const shillong = await prisma.destination.findFirst({ where: { slug: 'shillong' } });
  const rajasthan = await prisma.state.findFirst({ where: { code: 'RJ' } });
  const meghalaya = await prisma.state.findFirst({ where: { code: 'ML' } });

  await prisma.destination.update({
    where: { id: jaipur.id },
    data: {
      description: "The Pink City — India's first planned city, famed for its stunning Amber Fort, Hawa Mahal, and vibrant bazaars brimming with textiles and gems.",
      heroImage: 'https://images.unsplash.com/photo-1590050752117-23a9d7fc2173?w=1200&q=85',
    }
  });
  console.log('✅ Jaipur updated');

  await prisma.destination.update({
    where: { id: shillong.id },
    data: {
      description: 'The Scotland of the East — a charming hill station with colonial architecture, pine forests, and breathtaking viewpoints.',
      heroImage: 'https://images.unsplash.com/photo-1544256221-ca467e23363f?w=1200&q=85',
    }
  });
  console.log('✅ Shillong updated');

  if (rajasthan) {
    await prisma.state.update({
      where: { id: rajasthan.id },
      data: { coverImage: 'https://images.unsplash.com/photo-1599661046289-e31897846e41?w=1200&q=85' }
    });
    console.log('✅ Rajasthan state updated');
  }

  if (meghalaya) {
    await prisma.state.update({
      where: { id: meghalaya.id },
      data: { coverImage: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=1200&q=85' }
    });
    console.log('✅ Meghalaya state updated');
  }

  const spots = [
    { slug: 'hawa-mahal', priorityScore: 10, recommendedVisitSlot: 'morning', entryFee: 50, openingTime: '09:00', closingTime: '17:00', tags: JSON.stringify(['heritage', 'architecture', 'photography', 'iconic']), type: 'museum' },
    { slug: 'amer-fort', priorityScore: 10, recommendedVisitSlot: 'morning', entryFee: 200, openingTime: '08:00', closingTime: '17:30', tags: JSON.stringify(['fort', 'heritage', 'UNESCO', 'architecture']), type: 'museum' },
    { slug: 'city-palace', priorityScore: 9, recommendedVisitSlot: 'morning', entryFee: 500, openingTime: '09:30', closingTime: '17:00', tags: JSON.stringify(['palace', 'heritage', 'museum', 'royal']), type: 'museum' },
    { slug: 'jantar-mantar', priorityScore: 8, recommendedVisitSlot: 'morning', entryFee: 200, openingTime: '09:00', closingTime: '16:30', tags: JSON.stringify(['UNESCO', 'science', 'history', 'astronomy']), type: 'museum' },
    { slug: 'nahargarh', priorityScore: 9, recommendedVisitSlot: 'evening', entryFee: 50, openingTime: '10:00', closingTime: '18:00', tags: JSON.stringify(['fort', 'sunset', 'viewpoint', 'panorama']), type: 'viewpoint' },
    { slug: 'jal-mahal', priorityScore: 8, recommendedVisitSlot: 'evening', entryFee: 0, openingTime: '06:00', closingTime: '18:00', tags: JSON.stringify(['lake', 'palace', 'photography', 'scenic']), type: 'viewpoint' },
    { slug: 'albert-hall', priorityScore: 7, recommendedVisitSlot: 'afternoon', entryFee: 150, openingTime: '10:00', closingTime: '17:00', tags: JSON.stringify(['museum', 'heritage', 'art', 'history']), type: 'museum' },
    { slug: 'patrika-gate', priorityScore: 7, recommendedVisitSlot: 'evening', entryFee: 0, openingTime: '06:00', closingTime: '22:00', tags: JSON.stringify(['photography', 'free', 'colorful', 'instagram']), type: 'viewpoint' },
    { slug: 'umiam-lake', priorityScore: 9, recommendedVisitSlot: 'morning', entryFee: 20, openingTime: '06:00', closingTime: '18:00', tags: JSON.stringify(['lake', 'nature', 'scenic', 'boating']), type: 'nature' },
    { slug: 'elephant-falls', priorityScore: 9, recommendedVisitSlot: 'morning', entryFee: 20, openingTime: '09:00', closingTime: '17:00', tags: JSON.stringify(['waterfall', 'nature', 'photography']), type: 'nature' },
    { slug: 'shillong-peak', priorityScore: 8, recommendedVisitSlot: 'morning', entryFee: 100, openingTime: '08:00', closingTime: '15:00', tags: JSON.stringify(['viewpoint', 'panorama', 'photography']), type: 'viewpoint' },
    { slug: 'don-bosco-museum', priorityScore: 7, recommendedVisitSlot: 'afternoon', entryFee: 120, openingTime: '09:00', closingTime: '17:30', tags: JSON.stringify(['museum', 'culture', 'history']), type: 'museum' },
    { slug: 'ward-lake', priorityScore: 7, recommendedVisitSlot: 'morning', entryFee: 10, openingTime: '08:00', closingTime: '18:00', tags: JSON.stringify(['lake', 'nature', 'relaxation', 'boating']), type: 'nature' },
    { slug: 'mawlynnong', priorityScore: 9, recommendedVisitSlot: 'morning', entryFee: 0, openingTime: '06:00', closingTime: '18:00', tags: JSON.stringify(['village', 'cleanest', 'nature', 'root bridge']), type: 'nature' },
    { slug: 'double-decker-bridge', priorityScore: 10, recommendedVisitSlot: 'morning', entryFee: 0, openingTime: '06:00', closingTime: '18:00', tags: JSON.stringify(['living root bridge', 'trek', 'nature', 'UNESCO candidate']), type: 'nature' },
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

  console.log('\n🎉 ALL DONE — database enriched with images and metadata!');
}

update()
  .catch(e => { console.error('Error:', e.message); process.exit(1); })
  .finally(() => prisma.$disconnect());
