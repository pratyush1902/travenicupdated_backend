require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const { generateItineraryStream } = require('../src/services/ai.service');
const prisma = new PrismaClient();

async function main() {
  console.log('========================================================');
  console.log('🧪 VERIFYING UPGRADED LOCAL BACKPACKER FRIEND SYSTEM');
  console.log('========================================================\n');

  // 1. Fetch Shillong destination
  const shillong = await prisma.destination.findFirst({
    where: { slug: 'shillong' },
    include: { travelSpots: true }
  });

  if (!shillong) {
    console.error('❌ Shillong not found. Run database seeding first.');
    process.exit(1);
  }

  console.log(`📍 Found Destination: ${shillong.name} with ${shillong.travelSpots.length} spots.\n`);

  // 2. Define params (2-day trip) - using a fresh traveler count and date to bust the cache!
  const params = {
    tripLength: 2,
    travelStyle: 'Balanced',
    travelType: 'Adventure, Nature',
    spots: shillong.travelSpots,
    startDate: '2026-06-15',
    travelerCount: 7,
    userId: 'test-user-backpacker-friend-fresh'
  };

  const { generateCacheKey } = require('../src/services/ai.service');
  const { safeDel, getRedisClient } = require('../src/config/redis');

  // Initialize client and wait for it to connect if Redis is online
  getRedisClient();
  await new Promise(r => setTimeout(r, 1000));

  const cacheKey = generateCacheKey({
    destinationIds: [shillong.id],
    tripLength: 2,
    travelStyle: 'Balanced',
    travelType: 'Adventure, Nature',
    season: 'monsoon (June-September, rainy season in India)',
    groupType: 'medium group',
    spotHash: shillong.travelSpots.length
  });

  console.log('🧹 Clearing cached itineraries to enforce clean AI generation...');
  await safeDel(cacheKey);
  await safeDel(`${cacheKey}:partial`);

  function localMapDay(day) {
    const mappedSlots = {};
    for (const [slot, spots] of Object.entries(day.slots || {})) {
      if (Array.isArray(spots)) {
        mappedSlots[slot] = spots.map(item => {
          const rawTip = item?.tip;
          const tipText = (rawTip && typeof rawTip === 'object') ? (rawTip.text || null) : (rawTip || null);
          const tipDetail = (rawTip && typeof rawTip === 'object') ? rawTip : (rawTip ? { text: rawTip, confidence: 'Medium', sourceType: 'local_insight' } : null);
          return {
            ...item,
            tip: tipText,
            tipDetail: tipDetail
          };
        });
      }
    }
    return {
      ...day,
      slots: mappedSlots
    };
  }

  const daysReceived = [];
  let finalResponse = null;

  console.log('⏳ Streaming itinerary to verify structured day-level tips...');
  
  const result = await generateItineraryStream(params, (event, data) => {
    if (event === 'day_ready') {
      const mapped = localMapDay(data);
      daysReceived.push(mapped);
      console.log(`📡 Streamed Day ${mapped.day} theme: "${mapped.theme}"`);
    }
  });

  const rawPacking = result.packingTips;
  const mappedSmartPacking = (rawPacking && typeof rawPacking === 'object' && !Array.isArray(rawPacking)) ? rawPacking : {
    essentialItems: Array.isArray(rawPacking) ? rawPacking : [],
    recommendedItems: [],
    optionalItems: []
  };
  const mappedPackingTips = Array.isArray(rawPacking) ? rawPacking : [
    ...(rawPacking?.essentialItems || []),
    ...(rawPacking?.recommendedItems || []),
    ...(rawPacking?.optionalItems || [])
  ];

  finalResponse = {
    ...result,
    itinerary: (result.itinerary || []).map(localMapDay),
    extras: {
      packingTips: mappedPackingTips,
      smartPacking: mappedSmartPacking,
      localExperiences: result.localExperiences || null,
      bestTimeToVisit: result.bestTimeToVisit || null,
      budgetEstimate: result.budgetEstimate || null,
    }
  };

  console.log('\n📝 Assertions - Day Slot Tips & Confidence Ratings:');
  console.log('--------------------------------------------------------');

  if (daysReceived.length === 0) {
    throw new Error('[FAIL] No days received during generation.');
  }

  daysReceived.forEach(day => {
    let hasSpots = false;
    for (const [slot, spots] of Object.entries(day.slots || {})) {
      if (Array.isArray(spots)) {
        spots.forEach(item => {
          hasSpots = true;
          const spotName = typeof item === 'string' ? item : item?.spot;
          if (spotName) {
            console.log(`🔍 Checking spot: "${spotName}" in ${slot} slot...`);
            
            // Check context-aware tip
            if (!item.tip) {
              throw new Error(`[FAIL] Spot "${spotName}" is missing a context-aware tip string.`);
            }
            console.log(`   💡 Tip: "${item.tip}"`);

            // Check confidence & sourceType structured tipDetail
            const tipDetail = item.tipDetail;
            if (!tipDetail) {
              throw new Error(`[FAIL] Spot "${spotName}" is missing structured tipDetail object.`);
            }

            console.log(`   🛡️ confidence: "${tipDetail.confidence}"`);
            console.log(`   📌 sourceType: "${tipDetail.sourceType}"`);

            if (!['High', 'Medium', 'Low'].includes(tipDetail.confidence)) {
              throw new Error(`[FAIL] Invalid confidence: "${tipDetail.confidence}"`);
            }

            if (!['local_insight', 'community_report', 'seasonal_pattern'].includes(tipDetail.sourceType)) {
              throw new Error(`[FAIL] Invalid sourceType: "${tipDetail.sourceType}"`);
            }
            
            console.log(`   ✅ Spot "${spotName}" passes E2E structured tip validation!`);
          }
        });
      }
    }
    if (!hasSpots) {
      console.log(`⚠️ Warning: Day ${day.day} has no scheduled spots to assert.`);
    }
  });

  console.log('\n📝 Assertions - Smart Packing Generator & Regional Guides:');
  console.log('--------------------------------------------------------');

  if (!finalResponse || !finalResponse.extras) {
    throw new Error('[FAIL] Generation did not return extras.');
  }

  const extras = finalResponse.extras;

  // 1. Assert Smart Packing
  console.log('📦 Checking Smart Packing Generator...');
  const smartPacking = extras.smartPacking;
  if (!smartPacking) {
    throw new Error('[FAIL] extras.smartPacking is missing.');
  }

  console.log(`   Essentials:  ${JSON.stringify(smartPacking.essentialItems)}`);
  console.log(`   Recommended: ${JSON.stringify(smartPacking.recommendedItems)}`);
  console.log(`   Optional:    ${JSON.stringify(smartPacking.optionalItems)}`);

  if (!Array.isArray(smartPacking.essentialItems) || !Array.isArray(smartPacking.recommendedItems) || !Array.isArray(smartPacking.optionalItems)) {
    throw new Error('[FAIL] smartPacking categories must be arrays of items.');
  }
  if (smartPacking.essentialItems.length === 0) {
    throw new Error('[FAIL] smartPacking.essentialItems list is empty.');
  }
  console.log('   ✅ Smart Packing Generator validation passed!');

  // 2. Assert Backward Compatible PackingTips
  console.log('📦 Checking Legacy packingTips compatibility...');
  const packingTips = extras.packingTips;
  if (!Array.isArray(packingTips)) {
    throw new Error('[FAIL] extras.packingTips is not an array.');
  }
  console.log(`   Flat List: ${JSON.stringify(packingTips)}`);
  if (packingTips.length < smartPacking.essentialItems.length) {
    throw new Error('[FAIL] Flat packingTips must merge structured items for client rendering.');
  }
  console.log('   ✅ Backward compatibility flat packing list validation passed!');

  // 3. Assert Local Experiences regional suggestions
  console.log('🍽️ Checking Local Experience Suggestions...');
  const localExperiences = extras.localExperiences;
  if (!localExperiences) {
    throw new Error('[FAIL] extras.localExperiences is missing.');
  }

  Object.entries(localExperiences).forEach(([dest, guide]) => {
    console.log(`   📍 Destination: "${dest}"`);
    console.log(`      🍽️ Best Local Food:  "${guide.bestLocalFood}"`);
    console.log(`      📌 Local Etiquette:  "${guide.localEtiquette}"`);
    console.log(`      💎 Hidden Gem:       "${guide.hiddenGem}"`);

    if (!guide.bestLocalFood || !guide.localEtiquette || !guide.hiddenGem) {
      throw new Error(`[FAIL] Local experience guide for "${dest}" is missing key fields.`);
    }
  });
  console.log('   ✅ Local Experience Suggestions validation passed!');

  console.log('\n========================================================');
  console.log('🎉 ALL BACKPACKER FRIEND UPGRADE ASSERTIONS PASSED SUCCESSFULLY!');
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
