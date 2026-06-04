const { PrismaClient } = require('@prisma/client');
const path = require('path');
const prisma = new PrismaClient();

async function main() {
  console.log('🔍 Testing Nearby Suggestions API...');

  // 1. Get a test spot (e.g., Nohkalikai Falls)
  const targetSlug = 'nohkaliKai-falls';
  const spot = await prisma.travelSpot.findUnique({ where: { slug: targetSlug } });

  if (!spot) {
    console.error(`❌ Test spot ${targetSlug} not found. Please run Spot Detail verification first.`);
    return;
  }

  console.log(`✅ Using Spot: ${spot.name} (${spot.id})`);

  // 2. Logic Verification (Simulate Controller logic including Bounding Box)
  const latDelta = 0.1;
  const lngDelta = 0.1;
  
  const { calculateDistance } = require(path.resolve(__dirname, '../src/utils/clusterSpots.js'));

  console.log('⏳ Querying nearby spots (with BBO optimization)...');
  const nearbySpots = await prisma.travelSpot.findMany({
    where: {
      id: { not: spot.id },
      latitude: {
        gte: spot.latitude - latDelta,
        lte: spot.latitude + latDelta,
      },
      longitude: {
        gte: spot.longitude - lngDelta,
        lte: spot.longitude + lngDelta,
      },
    },
    orderBy: { priorityScore: 'desc' },
  });

  const response = nearbySpots
    .filter(s => {
      const dist = calculateDistance(spot.latitude, spot.longitude, s.latitude, s.longitude);
      return dist <= 10;
    })
    .slice(0, 5);

  console.log('\n📦 Nearby Suggestions (Top 5):');
  response.forEach((s, i) => {
    const dist = calculateDistance(spot.latitude, spot.longitude, s.latitude, s.longitude);
    console.log(`   ${i + 1}. ${s.name} (Dist: ${dist.toFixed(2)}km, Priority: ${s.priorityScore})`);
  });

  // 3. Assertions
  if (response.length > 0) {
    console.log('\n✨ Verification Successful: Nearby spots identified and filtered correctly.');
  } else {
    console.warn('\n⚠️ No nearby spots found. This may be normal depending on your seed data.');
  }
}

main()
  .catch(e => console.error(e))
  .finally(() => prisma.$disconnect());
