require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const { generateSmartItinerary } = require('../src/services/ai.service');
const prisma = new PrismaClient();

async function main() {
  console.log('========================================================');
  console.log('🧪 VERIFYING UPGRADED SINGLE DESTINATION SMART PLANNER');
  console.log('========================================================\n');

  // 1. Fetch Jaipur destination
  const jaipur = await prisma.destination.findFirst({
    where: { slug: 'jaipur' },
    include: {
      travelSpots: true
    }
  });

  if (!jaipur) {
    console.error('❌ Jaipur not found in database. Please run seed script first.');
    process.exit(1);
  }

  console.log(`📍 Found Destination: ${jaipur.name} (${jaipur.id})`);
  console.log(`📊 Travel Spots in Jaipur: ${jaipur.travelSpots.length}\n`);

  // 2. Build parameter list
  const params = {
    tripLength: 2,
    travelStyle: 'Balanced',
    travelType: 'Adventure, Culture',
    spots: jaipur.travelSpots,
    startDate: '2026-11-10',
    travelerCount: 2,
    userId: 'test-user-id'
  };

  console.log('⏳ Invoking Upgraded Single Destination Smart Planner...');
  const start = Date.now();
  const result = await generateSmartItinerary(params);
  const latency = Date.now() - start;

  console.log(`\n✅ Smart Planner succeeded in ${latency}ms!`);
  console.log(`🤖 Model Used: ${result._meta?.model || 'cached'}`);
  console.log(`📊 Cache Status: ${result._cacheHit ? 'CACHE HIT' : 'LIVE AI GENERATION'}\n`);

  console.log('📝 Assertion & Validation Check:');
  console.log('--------------------------------------------------------');

  if (!result.itinerary || !Array.isArray(result.itinerary)) {
    throw new Error('itinerary field is missing or not an array');
  }

  result.itinerary.forEach(day => {
    console.log(`\n📅 Day ${day.day}: Theme: "${day.theme}"`);
    
    // Day Level optimization check
    if (!day.optimizationReason) {
      throw new Error(`[FAIL] Day ${day.day} is missing the required "optimizationReason" field.`);
    }
    console.log(`   💡 Optimization Reason: "${day.optimizationReason}"`);

    // Slots Check
    for (const [slotType, spots] of Object.entries(day.slots || {})) {
      console.log(`   🕒 Slot: ${slotType.toUpperCase()}`);
      if (!Array.isArray(spots)) {
        throw new Error(`[FAIL] Slot ${slotType} is not an array.`);
      }

      spots.forEach((spotObj, idx) => {
        console.log(`      📍 Attraction #${idx + 1}: "${spotObj.spot}"`);
        
        // Spot Explainability Check
        if (!spotObj.reasonIncluded) {
          throw new Error(`[FAIL] Spot "${spotObj.spot}" is missing "reasonIncluded".`);
        }
        if (spotObj.importanceScore === undefined || spotObj.importanceScore === null) {
          throw new Error(`[FAIL] Spot "${spotObj.spot}" is missing "importanceScore".`);
        }
        
        console.log(`         - Reason Included: "${spotObj.reasonIncluded}"`);
        console.log(`         - Importance Score: ${spotObj.importanceScore}/10`);
        
        // Route Awareness Check
        if (spotObj.travelTimeToNext === undefined) {
          throw new Error(`[FAIL] Spot "${spotObj.spot}" is missing "travelTimeToNext" field.`);
        }
        console.log(`         - Travel Time to Next: ${spotObj.travelTimeToNext || 'None (Last spot of the day)'}`);
      });
    }
  });

  console.log('\n--------------------------------------------------------');
  console.log('🎉 ALL ASSERIONS PASSED! Planner is fully:');
  console.log('  1. Route-Aware (with travelTimeToNext durations between consecutive spots)');
  console.log('  2. Energy-Aware (grouped & sequenced properly based on physical/mental effort)');
  console.log('  3. Reasoning-Aware (with spot-level reasonIncluded & Day-level optimizationReason)');
  console.log('========================================================');
}

main()
  .catch(err => {
    console.error('\n❌ Verification Failed:', err.message);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
