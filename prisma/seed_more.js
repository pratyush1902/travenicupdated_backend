const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function seedMore() {
  console.log('🌱 Seeding More Destinations and Spots...\n');

  // ===================== KERALA =====================
  const kerala = await prisma.state.upsert({
    where: { name: 'Kerala' },
    update: {},
    create: { 
      name: 'Kerala', 
      code: 'KL', 
      description: 'God\'s Own Country — known for its palm-lined beaches, backwaters, and spices.',
      coverImage: 'https://images.unsplash.com/photo-1602216056096-3b40cc0c9944?w=1200&q=85'
    }
  });

  const munnar = await prisma.destination.upsert({
    where: { slug: 'munnar' },
    update: {},
    create: { 
      name: 'Munnar', 
      slug: 'munnar', 
      stateId: kerala.id,
      description: 'A town in the Western Ghats mountain range, surrounded by rolling hills dotted with tea plantations.',
      heroImage: 'https://images.unsplash.com/photo-1593693397690-362cb96667a5?w=1200&q=85',
      avgDays: 3,
      priorityScore: 8,
      type: 'region'
    }
  });

  await prisma.travelSpot.create({
    data: { 
      name: 'Eravikulam National Park', 
      slug: 'eravikulam-national-park', 
      latitude: 10.1416, 
      longitude: 77.0399, 
      destinationId: munnar.id,
      description: 'A national park along the Western Ghats, known for the endangered Nilgiri Tahr and blooming Neelakurinji flowers.',
      imageUrl: 'https://images.unsplash.com/photo-1593693397690-362cb96667a5?w=800&q=80',
      visitDurationMinutes: 120
    }
  });

  const alleppey = await prisma.destination.upsert({
    where: { slug: 'alleppey' },
    update: {},
    create: { 
      name: 'Alleppey', 
      slug: 'alleppey', 
      stateId: kerala.id,
      description: 'The Venice of the East — famous for houseboat cruises along the rustic Kerala backwaters.',
      heroImage: 'https://images.unsplash.com/photo-1602216056096-3b40cc0c9944?w=1200&q=85',
      avgDays: 2,
      priorityScore: 9,
      type: 'region'
    }
  });

  await prisma.travelSpot.create({
    data: { 
      name: 'Alleppey Backwaters', 
      slug: 'alleppey-backwaters', 
      latitude: 9.4981, 
      longitude: 76.3388, 
      destinationId: alleppey.id,
      description: 'A network of interconnected canals, rivers, lakes and inlets formed by more than 900 km of waterways.',
      imageUrl: 'https://images.unsplash.com/photo-1602216056096-3b40cc0c9944?w=800&q=80',
      visitDurationMinutes: 240
    }
  });

  // ===================== GOA =====================
  const goa = await prisma.state.upsert({
    where: { name: 'Goa' },
    update: {},
    create: { 
      name: 'Goa', 
      code: 'GA', 
      description: 'A pocket-sized paradise famous for its stunning beaches, stellar nightlife, and Portuguese heritage.',
      coverImage: 'https://images.unsplash.com/photo-1512343879784-a960bf40e7f2?w=1200&q=85'
    }
  });

  const northGoa = await prisma.destination.upsert({
    where: { slug: 'north-goa' },
    update: {},
    create: { 
      name: 'North Goa', 
      slug: 'north-goa', 
      stateId: goa.id,
      description: 'The party hub of Goa, boasting iconic beaches like Baga and Calangute, along with historic forts.',
      heroImage: 'https://images.unsplash.com/photo-1512343879784-a960bf40e7f2?w=1200&q=85',
      avgDays: 4,
      priorityScore: 10,
      type: 'region'
    }
  });

  await prisma.travelSpot.create({
    data: { 
      name: 'Baga Beach', 
      slug: 'baga-beach', 
      latitude: 15.5553, 
      longitude: 73.7517, 
      destinationId: northGoa.id,
      description: 'A popular beach destination in North Goa, famous for its water sports and vibrant nightlife.',
      imageUrl: 'https://images.unsplash.com/photo-1512343879784-a960bf40e7f2?w=800&q=80',
      visitDurationMinutes: 180
    }
  });

  await prisma.travelSpot.create({
    data: { 
      name: 'Aguada Fort', 
      slug: 'aguada-fort', 
      latitude: 15.4937, 
      longitude: 73.7645, 
      destinationId: northGoa.id,
      description: 'A well-preserved seventeenth-century Portuguese fort standing on Sinquerim Beach.',
      imageUrl: 'https://images.unsplash.com/photo-1534044199187-57354dc5c4d0?w=800&q=80',
      visitDurationMinutes: 90
    }
  });

  // ===================== UTTARAKHAND =====================
  const uttarakhand = await prisma.state.upsert({
    where: { name: 'Uttarakhand' },
    update: {},
    create: { 
      name: 'Uttarakhand', 
      code: 'UK', 
      description: 'Devbhoomi — the Land of the Gods, featuring the majestic Himalayas and sacred rivers.',
      coverImage: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=1200&q=85'
    }
  });

  const rishikesh = await prisma.destination.upsert({
    where: { slug: 'rishikesh' },
    update: {},
    create: { 
      name: 'Rishikesh', 
      slug: 'rishikesh', 
      stateId: uttarakhand.id,
      description: 'The Yoga Capital of the World, nestled in the Himalayan foothills beside the Ganges River.',
      heroImage: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=1200&q=85',
      avgDays: 3,
      priorityScore: 9,
      type: 'city'
    }
  });

  await prisma.travelSpot.create({
    data: { 
      name: 'Laxman Jhula', 
      slug: 'laxman-jhula', 
      latitude: 30.1248, 
      longitude: 78.3262, 
      destinationId: rishikesh.id,
      description: 'An iconic suspension bridge across the river Ganges.',
      imageUrl: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=800&q=80',
      visitDurationMinutes: 60
    }
  });

  console.log('\n🎉 Successfully seeded extra states, destinations, and spots!');
}

seedMore()
  .catch((e) => {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
