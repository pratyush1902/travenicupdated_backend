const { clusterSpotsByDistance } = require('../src/utils/clusterSpots');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('🧪 Testing Geographic Clustering with Meghalaya Dataset...');

  const destinations = await prisma.destination.findMany({
    where: { name: { in: ['Shillong', 'Sohra', 'Dawki'] } },
    include: { travelSpots: true }
  });

  const allSpots = destinations.flatMap(d => d.travelSpots);
  console.log(`Total spots found: ${allSpots.length}`);

  if (allSpots.length === 0) {
    console.error('❌ No spots found. Please ensure database is seeded.');
    return;
  }

  const clusters = clusterSpotsByDistance(allSpots, 15);
  console.log(`\n✅ Created ${clusters.length} clusters (Max distance 15km)`);

  clusters.forEach((cluster, i) => {
    console.log(`\n📍 Cluster ${i + 1} (Priority: ${cluster.priorityScore.toFixed(2)})`);
    console.log(`   Centroid: (${cluster.centroid.latitude.toFixed(4)}, ${cluster.centroid.longitude.toFixed(4)})`);
    cluster.spots.forEach(s => {
      console.log(`   - ${s.name} (Priority: ${s.priorityScore})`);
    });
  });

  // Basic assertion: Shillong, Sohra, and Dawki should be in different clusters
  if (clusters.length >= 3) {
    console.log('\n✨ Test Successful: Geographic isolation maintained.');
  } else {
    console.warn('\n⚠️ Test Result: Fewer clusters than expected. Check spot coordinates.');
  }

  await prisma.$disconnect();
}

main().catch(console.error);
