const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function seedActivities() {
  console.log('🌱 Seeding Activities...');

  const destinations = await prisma.destination.findMany({
    include: { travelSpots: { take: 1 } }
  });
  
  if (destinations.length === 0) {
    console.log('❌ No destinations found. Please seed destinations first.');
    return;
  }

  const activityData = [
    { name: 'Scuba Diving Adventure', description: 'Explore the underwater world with certified guides.', price: 2500, durationMinutes: 180, difficulty: 'Moderate' },
    { name: 'Heritage City Walk', description: 'A guided walk through the historical parts of the city.', price: 500, durationMinutes: 120, difficulty: 'Easy' },
    { name: 'Sunset Desert Safari', description: 'Jeep safari through the sand dunes with dinner.', price: 3500, durationMinutes: 240, difficulty: 'Easy' },
    { name: 'Mountain Paragliding', description: 'Tandem paragliding with panoramic mountain views.', price: 4500, durationMinutes: 60, difficulty: 'Hard' },
    { name: 'Traditional Cooking Class', description: 'Learn to cook authentic local dishes.', price: 1500, durationMinutes: 150, difficulty: 'Easy' },
    { name: 'Night Forest Trek', description: 'Guided trek through the forest to spot nocturnal wildlife.', price: 1200, durationMinutes: 180, difficulty: 'Moderate' },
    { name: 'River Rafting', description: 'Thrilling white water rafting experience.', price: 2000, durationMinutes: 120, difficulty: 'Hard' },
    { name: 'Yoga & Meditation Session', description: 'Sunrise yoga session by the river.', price: 800, durationMinutes: 90, difficulty: 'Easy' }
  ];

  for (const dest of destinations) {
    const spot = dest.travelSpots[0];
    if (!spot) {
      console.log(`⚠️ No spots found for destination ${dest.name}, skipping...`);
      continue;
    }

    for (const act of activityData) {
      const actId = `act-${dest.slug}-${act.name.toLowerCase().replace(/ /g, '-')}`;
      await prisma.activity.upsert({
        where: { id: actId },
        update: {
            travelSpotId: spot.id
        },
        create: {
          id: actId,
          name: act.name,
          description: act.description,
          price: act.price,
          durationMinutes: act.durationMinutes,
          difficulty: act.difficulty,
          isBookable: true,
          travelSpotId: spot.id
        }
      });
    }
  }

  console.log('✅ Activities seeded successfully.');
}

seedActivities()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
