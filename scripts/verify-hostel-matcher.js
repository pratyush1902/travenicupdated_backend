require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const { generateItineraryStream } = require('../src/services/ai.service');
const prisma = new PrismaClient();

async function main() {
  console.log('========================================================');
  console.log('🧪 VERIFYING BUDGET HOSTEL & SOCIAL HUB MATCHER');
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
    startDate: '2026-08-20', // monsoon/autumn cusp
    travelerCount: 4, // small group
    userId: 'test-user-hostel-matcher'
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
    groupType: 'small group',
    spotHash: shillong.travelSpots.length
  });

  console.log('🧹 Clearing cached itineraries to enforce clean AI generation...');
  await safeDel(cacheKey);
  await safeDel(`${cacheKey}:partial`);

  console.log('⏳ Streaming itinerary to verify stays & hub recommendations...');
  
  const result = await generateItineraryStream(params, (event, data) => {
    if (event === 'day_ready') {
      console.log(`📡 Streamed Day ${data.day} theme: "${data.theme}"`);
    }
  });

  console.log('\n📝 Assertions - Backpacker Hostels & Social Hubs Matching:');
  console.log('--------------------------------------------------------');

  if (!result || !result.hostels) {
    throw new Error('[FAIL] Generation response is missing the "hostels" object.');
  }

  const hostels = result.hostels;
  const uniqueDestinations = [...new Set(result.itinerary.map(d => d.destination).filter(Boolean))];

  uniqueDestinations.forEach(dest => {
    console.log(`🔍 Checking stays matching for Destination: "${dest}"...`);
    const list = hostels[dest];
    if (!list) {
      throw new Error(`[FAIL] No hostels matched for destination: "${dest}".`);
    }
    if (!Array.isArray(list)) {
      throw new Error(`[FAIL] Hostels key for "${dest}" must be an array.`);
    }
    if (list.length === 0) {
      throw new Error(`[FAIL] Hostels matched list for "${dest}" is empty.`);
    }

    list.forEach(item => {
      console.log(`   🏠 Name:           "${item.name}"`);
      console.log(`      Type:           "${item.type}"`);
      console.log(`      Est Price:      "${item.estimatedPrice}"`);
      console.log(`      Social Rating:  ★ ${item.socialRating}/10`);
      console.log(`      Vibe:           "${item.vibe}"`);
      console.log(`      Description:    "${item.description}"`);

      if (!item.name || !item.type || !item.estimatedPrice || item.socialRating === undefined || !item.vibe || !item.description) {
        throw new Error(`[FAIL] Hostel/Hub item is missing key fields.`);
      }

      if (!['hostel', 'hub'].includes(item.type)) {
        throw new Error(`[FAIL] Invalid stay type: "${item.type}".`);
      }

      const ratingNum = parseFloat(item.socialRating);
      if (isNaN(ratingNum) || ratingNum < 1.0 || ratingNum > 10.0) {
        throw new Error(`[FAIL] Invalid social atmosphere rating: "${item.socialRating}".`);
      }

      console.log(`      ✅ Stay/Hub "${item.name}" passes all assertions successfully!`);
    });
  });

  console.log('\n========================================================');
  console.log('🎉 ALL DYNAMIC HOSTEL MATCHER ASSERTIONS PASSED SUCCESSFULLY!');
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
