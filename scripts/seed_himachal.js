const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const bcrypt = require('bcrypt');

async function main() {
  console.log('Starting seed...');

  // 1. Create Admin User
  const adminPassword = await bcrypt.hash('Admin@123', 10);
  await prisma.user.upsert({
    where: { email: 'admin@travenic.com' },
    update: { role: 'ADMIN', isVerified: true },
    create: {
      fullName: 'Travenic Admin',
      email: 'admin@travenic.com',
      passwordHash: adminPassword,
      role: 'ADMIN',
      isVerified: true
    }
  });
  console.log('Admin user created: admin@travenic.com / Admin@123');

  // 2. Create State
  const himachal = await prisma.state.upsert({
    where: { name: 'Himachal Pradesh' },
    update: { code: 'HP' },
    create: {
      name: 'Himachal Pradesh',
      code: 'HP',
      description: 'The Land of Gods',
      coverImage: 'https://images.unsplash.com/photo-1626621341517-bbf3d9990a23'
    }
  });

  // 3. Create Destinations Helper
  const upsertDest = async (name, desc) => {
    const slug = name.toLowerCase().replace(/\s+/g, '-');
    return prisma.destination.upsert({
      where: { slug: slug },
      update: { stateId: himachal.id },
      create: {
        name,
        slug,
        stateId: himachal.id,
        description: desc,
        heroImage: 'https://images.unsplash.com/photo-1596484552834-6a58f850e0a1'
      }
    });
  };

  const manali = await upsertDest('Manali', 'Hub for adventure and backpackers.');
  const kasol = await upsertDest('Kasol', 'Little Israel of India.');
  const shimla = await upsertDest('Shimla', 'The Summer Capital of British India.');

  // 4. Add Travel Spots
  const spots = [
    // MANALI
    { name: 'Hadimba Devi Temple', destId: manali.id, type: 'temple', lat: 32.2483, lng: 77.1752, dur: 60, score: 9 },
    { name: 'Solang Valley', destId: manali.id, type: 'viewpoint', lat: 32.3166, lng: 77.1575, dur: 180, score: 10 },
    { name: 'Jogini Falls', destId: manali.id, type: 'waterfall', lat: 32.2618, lng: 77.1955, dur: 120, score: 8 },
    { name: 'Old Manali Market', destId: manali.id, type: 'market', lat: 32.2530, lng: 77.1764, dur: 90, score: 7 },
    { name: 'Vashisht Temple', destId: manali.id, type: 'temple', lat: 32.2568, lng: 77.1923, dur: 60, score: 7 },
    { name: 'Mall Road Manali', destId: manali.id, type: 'market', lat: 32.2435, lng: 77.1892, dur: 120, score: 9 },
    { name: 'Manali Nature Park', destId: manali.id, type: 'park', lat: 32.2285, lng: 77.1915, dur: 60, score: 6 },
    { name: 'Beas River Viewpoint', destId: manali.id, type: 'viewpoint', lat: 32.2355, lng: 77.1950, dur: 45, score: 8 },

    // KASOL
    { name: 'Manikaran Sahib', destId: kasol.id, type: 'temple', lat: 32.0270, lng: 77.3480, dur: 120, score: 9 },
    { name: 'Parvati River Trail', destId: kasol.id, type: 'village', lat: 32.0100, lng: 77.3150, dur: 90, score: 10 },
    { name: 'Chalal Village Hike', destId: kasol.id, type: 'trek', lat: 32.0050, lng: 77.3250, dur: 150, score: 8 },
    { name: 'Kasol Local Market', destId: kasol.id, type: 'market', lat: 32.0098, lng: 77.3150, dur: 60, score: 7 },
    { name: 'Tosh Village Explore', destId: kasol.id, type: 'village', lat: 32.0115, lng: 77.4520, dur: 240, score: 9 },
    { name: 'Grahan Trek Base camp', destId: kasol.id, type: 'trek', lat: 32.0080, lng: 77.3100, dur: 180, score: 7 },

    // SHIMLA
    { name: 'The Ridge Mall', destId: shimla.id, type: 'viewpoint', lat: 31.1048, lng: 77.1734, dur: 60, score: 10 },
    { name: 'Mall Road Central', destId: shimla.id, type: 'market', lat: 31.1045, lng: 77.1720, dur: 120, score: 9 },
    { name: 'Jakhu Hill Temple', destId: shimla.id, type: 'temple', lat: 31.1010, lng: 77.1850, dur: 90, score: 8 },
    { name: 'Christ Church Square', destId: shimla.id, type: 'museum', lat: 31.1049, lng: 77.1740, dur: 45, score: 8 },
    { name: 'Kufri Fun Park', destId: shimla.id, type: 'park', lat: 31.0980, lng: 77.2650, dur: 240, score: 7 },
    { name: 'Annandale Museum', destId: shimla.id, type: 'museum', lat: 31.1080, lng: 77.1550, dur: 90, score: 7 },
    { name: 'Tara Devi Hill', destId: shimla.id, type: 'temple', lat: 31.0550, lng: 77.1150, dur: 120, score: 6 }
  ];

  for (const s of spots) {
    const slug = s.name.toLowerCase().replace(/\s+/g, '-').replace(/[^\w-]/g, '');
    await prisma.travelSpot.upsert({
      where: { slug: slug },
      update: { 
        type: s.type, 
        latitude: s.lat, 
        longitude: s.lng, 
        visitDurationMinutes: s.dur, 
        priorityScore: s.score,
        destinationId: s.destId
      },
      create: {
        name: s.name,
        slug: slug,
        destinationId: s.destId,
        type: s.type,
        latitude: s.lat,
        longitude: s.lng,
        visitDurationMinutes: s.dur,
        priorityScore: s.score,
        description: `Experience the beauty of ${s.name} in Himachal.`,
        imageUrl: `https://images.unsplash.com/photo-1626621341517-bbf3d9990a23?q=80&w=400`
      }
    });
  }

  console.log('Seed completed successfully!');
}

main().catch(e => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
