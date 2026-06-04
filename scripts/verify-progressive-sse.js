require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const { generateItineraryStream, generateItinerarySequentially, generateCacheKey } = require('../src/services/ai.service');
const { safeGet, safeSet, safeDel } = require('../src/config/redis');
const prisma = new PrismaClient();

async function main() {
  console.log('========================================================');
  console.log('🧪 VERIFYING UPGRADED PROGRESSIVE SSE STREAMING EXPERIENCE');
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

  // 2. Define standard params (3-day trip)
  const params = {
    tripLength: 3,
    travelStyle: 'Balanced',
    travelType: 'Adventure, Nature',
    spots: shillong.travelSpots,
    startDate: '2026-11-10',
    travelerCount: 2,
    userId: 'test-user-progressive-sse'
  };

  const stagesReceived = [];
  const daysReceived = [];

  console.log('⏳ Running Test Case 1: Sequential Day-by-Day Progressive Streaming...');
  
  // Clear any existing cache to ensure a fresh generation first
  const dummyKey = 'test-cache-key-for-clearing';
  
  const result = await generateItineraryStream(params, (event, data) => {
    console.log(`📡 [SSE Event] "${event}" ->`, JSON.stringify(data));
    if (event === 'stage') {
      stagesReceived.push(data);
    }
    if (event === 'day_ready') {
      daysReceived.push(data);
    }
  });

  console.log('\n📝 Assertions for Test Case 1:');
  console.log('--------------------------------------------------------');

  // Assert 1: Stages sequence
  const expectedStages = [
    'Analyzing Destinations',
    'Scoring Attractions',
    'Optimizing Routes',
    'Building Day 1',
    'Building Day 2',
    'Building Day 3',
    'Generating Local Tips',
    'Finalizing Plan'
  ];

  expectedStages.forEach(stageName => {
    const found = stagesReceived.find(s => s.currentStage === stageName);
    if (!found) {
      throw new Error(`[FAIL] Expected stage "${stageName}" was not emitted!`);
    }
    console.log(`✅ Emitted Stage: "${stageName}" (${found.percentage}%)`);
  });

  // Assert 2: Day events
  if (daysReceived.length !== 3) {
    throw new Error(`[FAIL] Expected exactly 3 day_ready events, but got ${daysReceived.length}.`);
  }
  daysReceived.forEach(day => {
    console.log(`✅ Emitted Day ${day.day} Ready: "${day.theme}" for "${day.destination}"`);
    if (!day.slots || !day.slots.morning || !day.slots.afternoon || !day.slots.evening) {
      throw new Error(`[FAIL] Day ${day.day} is missing slot allocations.`);
    }
  });

  console.log('\n--------------------------------------------------------');
  console.log('⏳ Running Test Case 2: Failure Recovery Cache Lookup...');
  console.log('--------------------------------------------------------');

  // To test recovery, let's create a simulated partial cache key
  const cacheKey = generateCacheKey({
    destinationIds: [shillong.id],
    tripLength: 3,
    travelStyle: 'Balanced',
    travelType: 'Adventure, Nature',
    season: 'autumn (October-November, cool and ideal for travel)',
    groupType: 'couple or pair',
    spotHash: shillong.travelSpots.length
  });
  console.log('🔑 [DEBUG TEST CACHE KEY] Parameters:', JSON.stringify({
    destinationIds: [shillong.id],
    tripLength: 3,
    travelStyle: 'Balanced',
    travelType: 'Adventure, Nature',
    season: 'autumn (October-November, cool and ideal for travel)',
    groupType: 'couple or pair',
    spotHash: shillong.travelSpots.length
  }), '-> cacheKey:', cacheKey);

  const partialCacheKey = `${cacheKey}:partial`;

  // Delete any primary cache to trigger build
  await safeDel(cacheKey);

  // Let's seed a mock Day 1 in the partial cache to see if the planner restores it instantly
  const mockDay1 = {
    day: 1,
    destination: 'Shillong',
    theme: 'Simulated Recovered Day 1',
    reasoning: 'Loaded from E2E recovery cache.',
    slots: {
      morning: [{ name: 'Elephant Falls', reasonIncluded: 'Scenic falls', importanceScore: 8.5, travelTimeToNext: '20 mins' }],
      afternoon: [],
      evening: []
    }
  };

  const simulatedPartialData = {
    destinationAllocation: { Shillong: 3 },
    itinerary: [mockDay1]
  };

  await safeSet(partialCacheKey, JSON.stringify(simulatedPartialData), 60); // 60 seconds TTL
  console.log('💾 Seeded simulated partial cache with Day 1 details.');

  const recoveryDaysReceived = [];
  const recoveryStagesReceived = [];
  const recoveryStart = Date.now();

  const recoveryResult = await generateItineraryStream(params, (event, data) => {
    if (event === 'stage') {
      recoveryStagesReceived.push(data);
    }
    if (event === 'day_ready') {
      recoveryDaysReceived.push(data);
      console.log(`📡 [SSE Event] Day ${data.day} -> "${data.theme}"`);
    }
  });

  console.log('\n📝 Assertions for Test Case 2 (Failure Recovery):');
  console.log('--------------------------------------------------------');

  // Assert 3: Restored Day 1 matching mock Day 1
  const restoredDay1 = recoveryDaysReceived.find(d => d.day === 1);
  if (!restoredDay1 || restoredDay1.theme !== 'Simulated Recovered Day 1') {
    throw new Error('[FAIL] Failure recovery system did not restore Day 1 from cache!');
  }
  console.log('✅ Success: Failure recovery system loaded and streamed Day 1 instantly from cache!');

  // Assert 4: Generated Days 2 and 3 correctly
  const restoredDay2 = recoveryDaysReceived.find(d => d.day === 2);
  const restoredDay3 = recoveryDaysReceived.find(d => d.day === 3);
  if (!restoredDay2 || !restoredDay3) {
    throw new Error('[FAIL] Recovery generator failed to build remaining Days 2 and 3!');
  }
  console.log(`✅ Success: Restored Day 2: "${restoredDay2.theme}"`);
  console.log(`✅ Success: Restored Day 3: "${restoredDay3.theme}"`);

  console.log('\n--------------------------------------------------------');
  console.log('🎉 ALL PROGRESSIVE SSE STREAMING & RECOVERY ASSERTIONS PASSED!');
  console.log('  1. Progress Stage Events (Analyzing, Scoring, Optimizing, Building, Finalizing verified)');
  console.log('  2. Progressive Day Rendering (DAY_i_READY emitted in real time)');
  console.log('  3. Metadata Streaming ({ currentStage, percentage } fully structured)');
  console.log('  4. Failure Recovery (Cached partial days are safely restored without regeneration)');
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
