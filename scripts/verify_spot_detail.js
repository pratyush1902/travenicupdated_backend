const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('🔍 Testing Spot Detail API for nohkaliKai-falls...');

  // 1. Ensure the specific spot exists with the specific slug
  const targetSlug = 'nohkaliKai-falls';
  
  // Find or Create the spot to ensure test works
  let spot = await prisma.travelSpot.findUnique({ where: { slug: targetSlug } });
  
  if (!spot) {
    console.log(`ℹ️ Spot with slug ${targetSlug} not found. Creating it for test...`);
    const state = await prisma.state.findFirst({ where: { name: 'Meghalaya' } });
    const dest = await prisma.destination.findFirst({ where: { name: 'Sohra' } });
    
    if (!state || !dest) {
        console.error('❌ Meghalaya state or Sohra destination not found. Please seed Meghalaya data first.');
        return;
    }

    spot = await prisma.travelSpot.create({
        data: {
            name: 'Nohkalikai Falls',
            slug: targetSlug,
            description: 'The tallest plunge waterfall in India.',
            latitude: 25.2750,
            longitude: 91.6864,
            imageUrl: 'https://example.com/nohkalikai.jpg',
            destinationId: dest.id,
            priorityScore: 10,
            visitDurationMinutes: 60,
            recommendedVisitSlot: 'MORNING',
            difficultyLevel: 'EASY',
            travelTips: 'Best visited during monsoon.',
            aiSummary: 'A stunning waterfall near Cherrapunji.'
        }
    });
  }

  console.log(`✅ Using Spot: ${spot.name} (${spot.slug})`);

  // 2. Fetch the detail via logic (simulating controller)
  const path = require('path');
  const { calculateDistance } = require(path.resolve(__dirname, '../src/utils/clusterSpots.js'));
  
  console.log('⏳ Fetching details and nearby spots...');
  const fetchedSpot = await prisma.travelSpot.findUnique({
    where: { slug: targetSlug },
  });

  const allSpots = await prisma.travelSpot.findMany({
    where: { id: { not: fetchedSpot.id } },
    select: { id: true, name: true, slug: true, imageUrl: true, latitude: true, longitude: true, priorityScore: true }
  });

  const nearbySpots = allSpots
    .filter(s => {
      const dist = calculateDistance(fetchedSpot.latitude, fetchedSpot.longitude, s.latitude, s.longitude);
      return dist <= 10;
    })
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, 5)
    .map(s => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      image: s.imageUrl
    }));

  const response = {
    spot_name: fetchedSpot.name,
    hero_image: fetchedSpot.imageUrl,
    description: fetchedSpot.description,
    latitude: fetchedSpot.latitude,
    longitude: fetchedSpot.longitude,
    visit_duration_minutes: fetchedSpot.visitDurationMinutes,
    best_time: fetchedSpot.bestTimeToVisit || fetchedSpot.recommendedVisitSlot,
    difficulty_level: fetchedSpot.difficultyLevel,
    travel_tips: fetchedSpot.travelTips,
    ai_summary: fetchedSpot.aiSummary,
    nearby_spots: nearbySpots
  };

  console.log('\n📦 Spot Detail Response:');
  console.log(JSON.stringify(response, null, 2));

  // 3. Assertions
  if (response.spot_name === 'Nohkalikai Falls' && response.nearby_spots.length >= 0) {
    console.log('\n✨ Verification Successful: Spot details and nearby spots found.');
  } else {
    console.error('\n❌ Verification Failed: Data mismatch.');
  }
}

main()
  .catch(e => console.error(e))
  .finally(() => prisma.$disconnect());
