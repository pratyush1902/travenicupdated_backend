const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function enrichSpotsMetadata() {
  console.log('🚀 ENRICHING TRAVEL SPOTS METADATA WITH SCORING FIELDS...');

  const spots = await prisma.travelSpot.findMany();
  console.log(`Found ${spots.length} spots in the database.`);

  let updatedCount = 0;

  for (const spot of spots) {
    let physicalEffort = 5;
    let mentalEffort = 5;
    let popularity = 5.0;
    let reviewScore = 4.5;
    let uniqueness = 5.0;

    const nameLower = spot.name.toLowerCase();
    const typeLower = (spot.type || '').toLowerCase();
    const descLower = (spot.description || '').toLowerCase();

    // 1. Calculate Physical Effort (1-10)
    if (typeLower === 'trek' || nameLower.includes('bridge') || nameLower.includes('canyon') || nameLower.includes('hike')) {
      physicalEffort = spot.walkingRequiredMinutes > 60 ? 9 : 8;
    } else if (typeLower === 'waterfall' || typeLower === 'cave') {
      physicalEffort = 7;
    } else if (typeLower === 'temple' || typeLower === 'park' || typeLower === 'museum') {
      physicalEffort = 4;
    } else if (typeLower === 'lake' || typeLower === 'market' || typeLower === 'viewpoint') {
      physicalEffort = 3;
    } else {
      physicalEffort = 2; // Very relaxed / arrival spots
    }

    // 2. Calculate Mental Effort (1-10)
    if (typeLower === 'museum' || nameLower.includes('museum') || nameLower.includes('science')) {
      mentalEffort = 8;
    } else if (typeLower === 'temple' || nameLower.includes('historical') || nameLower.includes('palace')) {
      mentalEffort = 6;
    } else if (typeLower === 'nature' || typeLower === 'lake' || typeLower === 'waterfall' || typeLower === 'park') {
      mentalEffort = 2; // Scenic/Relaxing
    } else {
      mentalEffort = 4;
    }

    // 3. Calculate Popularity (1.0 - 10.0)
    // Scale based on Priority Score (1-10) + name length variance
    const prio = spot.priorityScore || 5;
    popularity = Math.min(10.0, Math.max(1.0, prio * 0.9 + (spot.name.length % 5) * 0.2));

    // 4. Calculate Review Score (1.0 - 5.0)
    reviewScore = Math.min(5.0, Math.max(1.0, 3.8 + (prio * 0.1) + (spot.name.length % 5) * 0.05));

    // 5. Calculate Uniqueness (1.0 - 10.0)
    if (nameLower.includes('double decker') || nameLower.includes('root bridge') || typeLower === 'cave' || nameLower.includes('canyon')) {
      uniqueness = 9.5;
    } else if (nameLower.includes('hawa mahal') || nameLower.includes('amer fort') || nameLower.includes('umiam lake')) {
      uniqueness = 9.0;
    } else if (typeLower === 'waterfall' || typeLower === 'museum') {
      uniqueness = 7.0;
    } else {
      uniqueness = 5.0;
    }

    // Update spot in DB
    await prisma.travelSpot.update({
      where: { id: spot.id },
      data: {
        physicalEffort,
        mentalEffort,
        popularity,
        reviewScore,
        uniqueness
      }
    });

    updatedCount++;
    console.log(`✅ Updated "${spot.name}" (${spot.slug}) | Physical: ${physicalEffort}, Mental: ${mentalEffort}, Popularity: ${popularity.toFixed(1)}, Review: ${reviewScore.toFixed(2)}, Uniqueness: ${uniqueness.toFixed(1)}`);
  }

  console.log(`\n🎉 Completed! Successfully enriched ${updatedCount} travel spots in the database.`);
}

enrichSpotsMetadata()
  .catch(err => {
    console.error('❌ Enrichment failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
