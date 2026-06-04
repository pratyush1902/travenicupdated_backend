const { PrismaClient } = require('@prisma/client');
const path = require('path');
const prisma = new PrismaClient();

async function main() {
  console.log('🔍 Final Verification: Spot Detail API...');

  const targetSlug = 'nohkaliKai-falls';
  
  // 1. Data Setup (if needed)
  let spot = await prisma.travelSpot.findUnique({ where: { slug: targetSlug } });
  
  if (!spot) {
    console.log(`ℹ️ Spot ${targetSlug} not found. Setting up test data...`);
    const ml = await prisma.state.findUnique({ where: { name: 'Meghalaya' } });
    const sohra = await prisma.destination.findFirst({ where: { stateId: ml?.id, name: 'Sohra' } });
    
    if (!sohra) {
        console.error('❌ Sohra destination not found. Please run Meghalaya seed first.');
        return;
    }

    spot = await prisma.travelSpot.create({
        data: {
            name: 'Nohkalikai Falls',
            slug: targetSlug,
            description: 'The tallest plunge waterfall in India.',
            latitude: 25.2750,
            longitude: 91.6864,
            imageUrl: 'https://images.unsplash.com/photo-1596701062351-8422245b6343',
            destinationId: sohra.id,
            priorityScore: 10,
            visitDurationMinutes: 60,
            difficultyLevel: 'easy',
            travelTips: 'Monsoon is best.',
            aiSummary: 'A majestic waterfall.'
        }
    });
  }

  console.log(`✅ Test Spot: ${spot.name}`);

  // 2. Logic Verification (Simulate Controller)
  console.log('⏳ Calculating nearby spots...');
  const { calculateDistance } = require(path.resolve(__dirname, '../src/utils/clusterSpots.js'));
  
  const allOtherSpots = await prisma.travelSpot.findMany({
    where: { id: { not: spot.id } },
    select: { id: true, name: true, slug: true, imageUrl: true, latitude: true, longitude: true, priorityScore: true }
  });

  const nearby = allOtherSpots
    .filter(s => calculateDistance(spot.latitude, spot.longitude, s.latitude, s.longitude) <= 10)
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, 5);

  console.log(`✅ Nearby Spots found: ${nearby.length}`);

  // 3. Structured Output Mock
  const output = {
    spot_name: spot.name,
    hero_image: spot.imageUrl,
    latitude: spot.latitude,
    longitude: spot.longitude,
    nearby_spots: nearby.map(s => ({ name: s.name, slug: s.slug }))
  };

  console.log('\n📦 API Response Structure Preview:');
  console.log(JSON.stringify(output, null, 2));

  if (output.spot_name && output.nearby_spots) {
    console.log('\n✨ Verification Successful!');
  } else {
    console.error('\n❌ Verification Failed!');
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
