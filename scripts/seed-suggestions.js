const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function seedSuggestions() {
  console.log('🌱 Seeding additional Travel Spots for Suggestions...\n');

  // 1. Get existing Destinations or create them
  const states = await prisma.state.findMany();
  const getId = (name) => states.find(s => s.name === name)?.id;
  
  let delhiStateId = getId('Delhi');
  if (!delhiStateId) {
    const delhiState = await prisma.state.create({ data: { name: 'Delhi', code: 'DL', description: 'Capital of India' } });
    delhiStateId = delhiState.id;
  }

  let maharashtraStateId = getId('Maharashtra');
  if (!maharashtraStateId) {
    const maharashtraState = await prisma.state.create({ data: { name: 'Maharashtra', code: 'MH', description: 'Gateway to India' } });
    maharashtraStateId = maharashtraState.id;
  }

  let upStateId = getId('Uttar Pradesh');
  if (!upStateId) {
    const upState = await prisma.state.create({ data: { name: 'Uttar Pradesh', code: 'UP', description: 'Heart of India' } });
    upStateId = upState.id;
  }

  const rajasthan = states.find(s => s.name === 'Rajasthan');

  // Destinations
  const delhi = await prisma.destination.upsert({
    where: { slug: 'delhi' },
    update: {},
    create: { name: 'Delhi', slug: 'delhi', stateId: delhiStateId }
  });

  const agra = await prisma.destination.upsert({
    where: { slug: 'agra' },
    update: {},
    create: { name: 'Agra', slug: 'agra', stateId: upStateId }
  });

  const mumbai = await prisma.destination.upsert({
    where: { slug: 'mumbai' },
    update: {},
    create: { name: 'Mumbai', slug: 'mumbai', stateId: maharashtraStateId }
  });

  let jaipur = await prisma.destination.findUnique({ where: { slug: 'jaipur' } });
  if (!jaipur) {
    jaipur = await prisma.destination.create({ 
      data: { name: 'Jaipur', slug: 'jaipur', stateId: rajasthan?.id || (await prisma.state.findFirst({ where: { name: 'Rajasthan' } }))?.id } 
    });
  }

  // 2. Spots Data
  const spots = [
    // Delhi Cluster 1 (Central/Old Delhi)
    { name: 'Red Fort', latitude: 28.6562, longitude: 77.2410, dest: delhi.id, type: 'museum', duration: 120 },
    { name: 'Jama Masjid', latitude: 28.6507, longitude: 77.2334, dest: delhi.id, type: 'temple', duration: 60 },
    { name: 'Chandni Chowk', latitude: 28.6505, longitude: 77.2303, dest: delhi.id, type: 'market', duration: 180 },
    { name: 'Raj Ghat', latitude: 28.6406, longitude: 77.2495, dest: delhi.id, type: 'park', duration: 45 },

    // Delhi Cluster 2 (South Delhi)
    { name: 'Qutub Minar', latitude: 28.5245, longitude: 77.1855, dest: delhi.id, type: 'museum', duration: 90 },
    { name: 'Lotus Temple', latitude: 28.5535, longitude: 77.2588, dest: delhi.id, type: 'temple', duration: 60 },
    { name: 'Humayun\'s Tomb', latitude: 28.5933, longitude: 77.2507, dest: delhi.id, type: 'museum', duration: 90 },
    { name: 'Hauz Khas Village', latitude: 28.5523, longitude: 77.1944, dest: delhi.id, type: 'village', duration: 120 },

    // Agra Cluster
    { name: 'Taj Mahal', latitude: 27.1751, longitude: 78.0421, dest: agra.id, type: 'museum', duration: 180 },
    { name: 'Agra Fort', latitude: 27.1795, longitude: 78.0211, dest: agra.id, type: 'museum', duration: 120 },
    { name: 'Mehtab Bagh', latitude: 27.1843, longitude: 78.0422, dest: agra.id, type: 'park', duration: 60 },
    { name: 'Itimad-ud-Daulah', latitude: 27.1928, longitude: 78.0310, dest: agra.id, type: 'temple', duration: 60 },

    // Mumbai Cluster (South Mumbai)
    { name: 'Gateway of India', latitude: 18.9220, longitude: 72.8347, dest: mumbai.id, type: 'museum', duration: 45 },
    { name: 'Marine Drive', latitude: 18.9440, longitude: 72.8230, dest: mumbai.id, type: 'viewpoint', duration: 60 },
    { name: 'Chhatrapati Shivaji Maharaj Terminus', latitude: 18.9402, longitude: 72.8352, dest: mumbai.id, type: 'museum', duration: 60 },
    { name: 'Colaba Causeway', latitude: 18.9227, longitude: 72.8316, dest: mumbai.id, type: 'market', duration: 120 },

    // Jaipur Cluster (Additional)
    { name: 'Birla Mandir', latitude: 26.8920, longitude: 75.8150, dest: jaipur.id, type: 'temple', duration: 60 },
    { name: 'Galtaji Temple', latitude: 26.9167, longitude: 75.8583, dest: jaipur.id, type: 'temple', duration: 90 },
    { name: 'Sisodia Rani Garden', latitude: 26.8917, longitude: 75.8650, dest: jaipur.id, type: 'park', duration: 60 },
    { name: 'Bapu Bazar', latitude: 26.9189, longitude: 75.8239, dest: jaipur.id, type: 'market', duration: 180 },
  ];

  for (const s of spots) {
    const slug = s.name.toLowerCase().replace(/ /g, '-').replace(/[^\w-]/g, '');
    await prisma.travelSpot.upsert({
      where: { slug },
      update: {},
      create: {
        name: s.name,
        slug,
        latitude: s.latitude,
        longitude: s.longitude,
        destinationId: s.dest,
        type: s.type,
        visitDurationMinutes: s.duration,
        description: `Experience the beauty and history of ${s.name} in the heart of India.`,
        imageUrl: `https://images.unsplash.com/photo-${Math.floor(Math.random() * 1000000)}?w=800&q=80`,
        priorityScore: Math.floor(Math.random() * 50) + 50
      }
    });
  }

  console.log(`\n🎉 Seeded ${spots.length} additional spots!`);
}

seedSuggestions()
  .catch((e) => {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
