/**
 * Phase 2 tests: Location-aware nearby search across VTM & Kora, uncached OSRM table routing,
 * provider interface, DB + Marketplace first, deduplication, widening, diet/hours/healthcare rules,
 * FREE daily limit, external cap, model tool-calling check, and Add-to-Plan confirmation.
 * Run: node src/tests/nearby.phase2.test.js
 */
require('dotenv').config();

const assert = require('assert');
const crypto = require('crypto');
const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const { getNearbyTravelTimesTable } = require('../services/routing.service');
const {
  MODEL_CHAIN,
  supportsToolCalling,
  callGroqChatWithTools,
  SEARCH_NEARBY_TOOL,
} = require('../services/ai.service');
const { getDestinationTimezone } = require('../utils/destinationTimezone');
const { evaluatePlaceOpeningStatus } = require('../utils/openingHours');
const {
  shouldHandleAsNearbySearch,
  parseNearbyIntentDeterministic,
  evaluateDietStatus,
  deduplicatePlaces,
  executeNearbySearch,
  runSharedNearbyChat,
} = require('../services/nearbySearch.service');
const { chat } = require('../controllers/vtm.controller');
const { chatWithAssistant } = require('../controllers/ai.controller');
const { searchNearbyMore, confirmAddNearbyToPlan } = require('../controllers/vtmNearby.controller');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}\n        ${err.stack || err.message}`);
  }
}

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

async function run() {
  console.log('\nPhase 2 Nearby Search Tests\n');

  // ─── Unit Tests ──────────────────────────────────────────────────────────

  await test('shouldHandleAsNearbySearch classifies English, Hindi, Hinglish & excludes packing/weather', () => {
    const positives = [
      'Place to eat near me',
      'Koi achhi jagah khane ke liye?',
      'mere paas koi hospital hai kya?',
      'food near my next stop',
      'agla stop ke paas khana',
      'अगले स्टॉप के पास खाना',
      'cafes in Shillong',
      'atm near my hotel',
      'पास में पेट्रोल पंप',
    ];
    for (const q of positives) {
      assert.strictEqual(shouldHandleAsNearbySearch(q), true, `Expected true for "${q}"`);
    }

    const negatives = [
      'What should I pack?',
      'How is the weather today?',
      "What's my plan today?",
      'lunch 450',
      'note: amazing sunset',
    ];
    for (const q of negatives) {
      assert.strictEqual(shouldHandleAsNearbySearch(q), false, `Expected false for "${q}"`);
    }
  });

  await test('parseNearbyIntentDeterministic parses anchor, category, query in English, Hindi, Hinglish', () => {
    const q1 = parseNearbyIntentDeterministic('Koi achhi jagah khane ke liye?');
    assert.strictEqual(q1.category, 'food');
    assert.strictEqual(q1.anchor, 'current_location');

    const q2 = parseNearbyIntentDeterministic('coffee near my hotel');
    assert.strictEqual(q2.category, 'food');
    assert.strictEqual(q2.anchor, 'hotel');

    const q3 = parseNearbyIntentDeterministic('food near my next stop');
    assert.strictEqual(q3.category, 'food');
    assert.strictEqual(q3.anchor, 'next_stop');

    const q4 = parseNearbyIntentDeterministic('best cafes in Shillong');
    assert.strictEqual(q4.category, 'food');
    assert.strictEqual(q4.anchor, 'named_place');
    assert.strictEqual(q4.place_name.toLowerCase(), 'shillong');

    const q5 = parseNearbyIntentDeterministic('mere paas aspatal');
    assert.strictEqual(q5.category, 'hospital');
    assert.strictEqual(q5.anchor, 'current_location');

    const q6 = parseNearbyIntentDeterministic('अगले स्टॉप के पास दवाई');
    assert.strictEqual(q6.category, 'pharmacy');
    assert.strictEqual(q6.anchor, 'next_stop');
  });

  await test('MODEL_CHAIN models support tool calling and unsupported models are skipped', async () => {
    for (const m of MODEL_CHAIN) {
      assert.strictEqual(supportsToolCalling(m), true, `Expected MODEL_CHAIN member ${m} to support tools`);
    }
    assert.strictEqual(supportsToolCalling('allam-2-7b'), false);
    assert.strictEqual(supportsToolCalling('whisper-large-v3'), false);

    const calledModels = [];
    const res = await callGroqChatWithTools(
      [{ role: 'user', content: 'hi' }],
      {
        prisma,
        modelChain: ['allam-2-7b', 'openai/gpt-oss-120b'],
        httpPost: async (_url, body) => {
          calledModels.push(body.model);
          return {
            data: {
              choices: [{ message: { content: 'Done' } }],
              usage: { prompt_tokens: 5, completion_tokens: 3 },
            },
          };
        },
      }
    );
    assert.deepStrictEqual(calledModels, ['openai/gpt-oss-120b']);
    assert.deepStrictEqual(res.skippedModels, ['allam-2-7b']);
  });

  await test('destinationTimezone never defaults non-India destinations to Asia/Kolkata', () => {
    assert.strictEqual(getDestinationTimezone({ destinationName: 'Shillong' }), 'Asia/Kolkata');
    assert.strictEqual(getDestinationTimezone({ destinationName: 'Patna' }), 'Asia/Kolkata');
    assert.strictEqual(getDestinationTimezone({ destinationName: 'Tokyo' }), 'Asia/Tokyo');
    assert.strictEqual(getDestinationTimezone({ destinationName: 'London' }), 'Europe/London');
    assert.notStrictEqual(getDestinationTimezone({ lat: 48.8566, lng: 2.3522 }), 'Asia/Kolkata');
  });

  await test('openingHours handles known, closed, and unknown ("Call to confirm")', () => {
    const noonUtcBangkok = new Date('2026-12-26T05:00:00Z'); // 12:00 in Bangkok
    const open = evaluatePlaceOpeningStatus({
      openingHours: 'Mo-Su 09:00-22:00',
      timeZone: 'Asia/Bangkok',
      now: noonUtcBangkok,
    });
    assert.strictEqual(open.status, 'OPEN');

    const lateNight = new Date('2026-12-26T17:30:00Z'); // 23:00 in IST
    const closed = evaluatePlaceOpeningStatus({
      openingTime: '09:00',
      closingTime: '21:00',
      timeZone: 'Asia/Kolkata',
      now: lateNight,
    });
    assert.strictEqual(closed.status, 'CLOSED');

    const unknown = evaluatePlaceOpeningStatus({ openingHours: null, timeZone: 'Asia/Kolkata' });
    assert.strictEqual(unknown.status, 'UNKNOWN');
    assert.strictEqual(unknown.label, 'Call to confirm');
  });

  await test('diet check never infers and labels unknown diet places as "Not confirmed"', () => {
    assert.deepStrictEqual(evaluateDietStatus(null, { dietTags: {} }), { compatible: true, dietStatus: null });
    assert.deepStrictEqual(evaluateDietStatus('veg', { dietTags: {} }), { compatible: true, dietStatus: 'Not confirmed' });
    assert.deepStrictEqual(evaluateDietStatus('veg', { dietTags: { 'diet:vegetarian': 'yes' } }), {
      compatible: true,
      dietStatus: 'Vegetarian confirmed',
    });
    assert.strictEqual(evaluateDietStatus('veg', { dietTags: { 'diet:vegetarian': 'no' } }).compatible, false);
  });

  await test('getNearbyTravelTimesTable sends ONE OSRM table request, skips cache, and drops +5m/5m minimum', async () => {
    let httpCalls = 0;
    let capturedUrl = '';
    const beforeRouteCount = await prisma.travelRoute.count();

    const tableRes = await getNearbyTravelTimesTable(
      { lat: 25.5788, lng: 91.8933 },
      [
        { key: 'p1', lat: 25.58, lng: 91.895 },
        { key: 'p2', lat: 25.585, lng: 91.901 },
      ],
      {
        osrmBaseUrl: 'https://custom-osrm.example.com',
        httpGet: async (url) => {
          httpCalls++;
          capturedUrl = url;
          return {
            data: {
              durations: [[110, 420]], // 2 min and 7 min raw driving
              distances: [[650, 2900]],
            },
          };
        },
      }
    );

    assert.strictEqual(httpCalls, 1);
    assert.ok(capturedUrl.startsWith('https://custom-osrm.example.com/table/v1/driving/'));
    assert.strictEqual(tableRes.osrmUsed, true);
    assert.strictEqual(tableRes.results.get('p1').travelTimeMinutes, 2); // No +5m buffer or 5m minimum
    assert.strictEqual(tableRes.results.get('p1').travelMode, 'driving');
    assert.strictEqual(tableRes.results.get('p2').travelTimeMinutes, 7);

    const afterRouteCount = await prisma.travelRoute.count();
    assert.strictEqual(afterRouteCount, beforeRouteCount);
  });

  await test('deduplicatePlaces merges DB + external places by name and distance', () => {
    const out = deduplicatePlaces([
      { id: 'ex1', source: 'travenic_sponsored', sourceId: 'ex1', name: 'Cafe Shillong', lat: 25.575, lng: 91.891, isSponsored: true, badge: 'Sponsored' },
      { id: 'osm1', source: 'overpass', sourceId: 'osm1', name: 'Cafe Shillong Heritage', lat: 25.5752, lng: 91.8911, openingHours: '09:00-22:00', isSponsored: false },
    ]);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].isSponsored, true);
    assert.strictEqual(out[0].openingHours, '09:00-22:00');
  });

  // ─── End-to-End Integration Tests with DB & Mocked External Providers ────

  const suffix = crypto.randomUUID().slice(0, 8);
  let freeUser = null;
  let proUser = null;
  let testState = null;
  let shillongDest = null;
  let patnaDest = null;
  let shillongSpot = null;
  let patnaSpot = null;
  let tripWithStops = null;

  try {
    testState = await prisma.state.create({
      data: { name: `Phase2State_${suffix}`, code: `P2${suffix.slice(0, 4)}`.toUpperCase() },
    });
    shillongDest = await prisma.destination.create({
      data: { name: `ShillongTest_${suffix}`, slug: `shillong-t-${suffix}`, stateId: testState.id },
    });
    patnaDest = await prisma.destination.create({
      data: { name: `PatnaTest_${suffix}`, slug: `patna-t-${suffix}`, stateId: testState.id },
    });
    shillongSpot = await prisma.travelSpot.create({
      data: {
        name: `Ward Lake Hub ${suffix}`,
        slug: `ward-hub-${suffix}`,
        type: 'market',
        tags: ['food', 'cafe'],
        latitude: 25.91,
        longitude: 91.99,
        openingTime: '08:00',
        closingTime: '22:00',
        entryFee: 20,
        destinationId: shillongDest.id,
      },
    });
    patnaSpot = await prisma.travelSpot.create({
      data: {
        name: `Patna Next Stop ${suffix}`,
        slug: `patna-next-${suffix}`,
        type: 'museum',
        latitude: 25.609,
        longitude: 85.1376,
        openingTime: '09:00',
        closingTime: '21:00',
        destinationId: patnaDest.id,
      },
    });

    await prisma.exclusiveListing.create({
      data: {
        id: `excl_${suffix}`,
        name: `Partner Dhaba ${suffix}`,
        category: 'FOOD',
        destinationId: shillongDest.id,
        shortDescription: 'Curated local partner',
        price: '₹350',
        rating: 4.8,
        isActive: true,
        updatedAt: new Date(),
      },
    });

    freeUser = await prisma.user.create({
      data: {
        fullName: 'Free User P2',
        email: `free_p2_${suffix}@example.com`,
        passwordHash: 'hash',
        plan: 'FREE',
        dna: { preferences: { diet: 'veg' } },
      },
    });
    proUser = await prisma.user.create({
      data: {
        fullName: 'Pro User P2',
        email: `pro_p2_${suffix}@example.com`,
        passwordHash: 'hash',
        plan: 'PRO',
      },
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today.getTime() + 86400000);
    tripWithStops = await prisma.trip.create({
      data: {
        title: `Phase 2 Trip ${suffix}`,
        startDate: today,
        endDate: tomorrow,
        status: 'ONGOING',
        userId: proUser.id,
        stateId: testState.id,
        destinationId: patnaDest.id,
      },
    });

    const itDay = await prisma.itineraryDay.create({
      data: {
        tripId: tripWithStops.id,
        dayNumber: 1,
        date: today,
        destinationId: patnaDest.id,
      },
    });
    const itSlot = await prisma.slot.create({
      data: {
        dayId: itDay.id,
        slotType: 'AFTERNOON',
        startTime: '12:00',
        endTime: '23:30',
        position: 1,
      },
    });
    await prisma.block.create({
      data: {
        slotId: itSlot.id,
        blockType: 'SPOT',
        spotId: patnaSpot.id,
        title: patnaSpot.name,
        startTime: '23:45',
        endTime: '23:59',
        duration: 45,
        orderIndex: 1,
      },
    });

    await prisma.externalBooking.create({
      data: {
        tripId: tripWithStops.id,
        userId: proUser.id,
        type: 'HOTEL',
        title: `Hotel Maurya Patna`,
        status: 'CONFIRMED',
      },
    });

    const mockPlaces = {
      name: 'mock_overpass',
      async searchNearby({ category, lat, lng, radiusMeters }) {
        // Return results at 5km for widening test when searching Patna ATM
        if (category === 'atm' && radiusMeters < 5000) {
          return { places: [], provider: 'overpass', attribution: '© OpenStreetMap contributors' };
        }
        if (category === 'toilet') {
          return { places: [], provider: 'overpass', attribution: '© OpenStreetMap contributors' };
        }
        if (category === 'hospital') {
          return {
            places: [
              {
                externalId: 'h1',
                name: 'Far Multi Specialty (Vegetarian Tag)',
                category: 'hospital',
                typeLabel: 'Hospital',
                lat: lat + 0.02,
                lng: lng + 0.02,
                openingHours: '24/7',
                dietTags: { 'diet:vegetarian': 'yes' },
                source: 'overpass',
              },
              {
                externalId: 'h2',
                name: 'Nearest Emergency Clinic',
                category: 'hospital',
                typeLabel: 'Hospital',
                lat: lat + 0.002,
                lng: lng + 0.002,
                openingHours: null,
                dietTags: { 'diet:vegetarian': 'no' }, // Must NOT be filtered for hospital!
                source: 'overpass',
              },
            ],
            provider: 'overpass',
            attribution: '© OpenStreetMap contributors',
          };
        }
        return {
          places: [
            {
              externalId: 'ext-food-1',
              name: 'Street Biryani Corner',
              category,
              typeLabel: 'Restaurant',
              lat: lat + 0.003,
              lng: lng + 0.003,
              openingHours: null, // Unknown hours -> "Call to confirm"
              price: '₹250',
              dietTags: {}, // Unknown diet -> "Not confirmed"
              source: 'overpass',
            },
            {
              externalId: 'ext-food-2',
              name: 'Pure Meat Grill',
              category,
              typeLabel: 'Restaurant',
              lat: lat + 0.001,
              lng: lng + 0.001,
              openingHours: 'Mo-Su 00:00-23:59',
              price: '₹400',
              dietTags: { 'diet:vegetarian': 'no' }, // Excluded for veg user
              source: 'overpass',
            },
          ],
          provider: 'overpass',
          attribution: '© OpenStreetMap contributors',
        };
      },
    };

    const mockRoutingTable = async (origin, candidates) => {
      const results = new Map();
      candidates.forEach((c, idx) => {
        const keyStr = String(c?.key || '');
        const isNearestHospital = keyStr.includes('h2');
        const isPriorityTestFixture =
          keyStr.includes('ext-food-1') ||
          keyStr.includes(shillongSpot.id) ||
          keyStr.includes(`excl_${suffix}`);
        const mins = isNearestHospital ? 3 : isPriorityTestFixture ? 4 : 15 + idx * 4;
        const distKm = isNearestHospital ? 0.6 : isPriorityTestFixture ? 0.9 : 2.5;
        results.set(c.key, { distanceKm: distKm, travelTimeMinutes: mins, travelMode: 'driving' });
      });
      return { results, provider: 'mock_osrm', osrmUsed: true };
    };

    const mockGeocode = async (placeQuery) => {
      const low = String(placeQuery).toLowerCase();
      if (low.includes('shillong')) return { lat: 25.91, lng: 91.99, label: shillongDest.name, destinationId: shillongDest.id, destinationName: shillongDest.name };
      if (low.includes('maurya')) return { lat: 25.61, lng: 85.142, label: 'Hotel Maurya Patna', destinationId: patnaDest.id, destinationName: patnaDest.name };
      return null;
    };

    await test('near me search returns cards, unknown hours -> "Call to confirm", unknown diet -> "Not confirmed", and Sponsored badge', async () => {
      const res = await executeNearbySearch({
        category: 'food',
        anchor: 'current_location',
        userId: freeUser.id, // FREE user with explicit veg preference and NO trip!
        incomingLocation: { lat: 25.91, lng: 91.99, accuracy: 20, timestamp: new Date().toISOString() },
        placesProvider: mockPlaces,
        routingTableFn: mockRoutingTable,
        geocodeFn: mockGeocode,
      });
      assert.strictEqual(res.ok, true);
      assert.ok(res.cards.length > 0 && res.cards.length <= 3);
      // Should exclude Pure Meat Grill due to veg preference
      assert.strictEqual(res.cards.some((c) => c.name === 'Pure Meat Grill'), false);
      const streetCard = res.cards.find((c) => c.name === 'Street Biryani Corner');
      assert.ok(streetCard);
      assert.strictEqual(streetCard.openStatusText, 'Call to confirm');
      assert.strictEqual(streetCard.dietStatus, 'Not confirmed');
      // Should include DB Sponsored or DB Spot match
      const dbCard = res.cards.find((c) => c.name.includes('Ward Lake Hub'));
      assert.ok(dbCard);
    });

    await test('near hotel resolves ExternalBooking hotel anchor cleanly', async () => {
      const ctx = { trip: tripWithStops, destinationId: patnaDest.id, destinationName: patnaDest.name, blocks: [], nextBlock: null };
      const res = await executeNearbySearch({
        category: 'food',
        anchor: 'hotel',
        userId: proUser.id,
        ctx,
        placesProvider: mockPlaces,
        routingTableFn: mockRoutingTable,
        geocodeFn: mockGeocode,
      });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.anchor, 'hotel');
      assert.strictEqual(res.anchorLabel, 'Hotel Maurya Patna');
      assert.ok(res.cards.length > 0);
    });

    await test('near next stop resolves Block TravelSpot and notes schedule gap', async () => {
      const ctx = {
        trip: tripWithStops,
        destinationId: patnaDest.id,
        destinationName: patnaDest.name,
        blocks: [{ id: 'b1', spotId: patnaSpot.id, title: patnaSpot.name, startTime: '23:45' }],
        nextBlock: { id: 'b1', spotId: patnaSpot.id, title: patnaSpot.name, startTime: '23:45' },
      };
      const res = await executeNearbySearch({
        category: 'food',
        anchor: 'next_stop',
        userId: proUser.id,
        ctx,
        placesProvider: mockPlaces,
        routingTableFn: mockRoutingTable,
        geocodeFn: mockGeocode,
      });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.anchor, 'next_stop');
      assert.strictEqual(res.anchorLabel, patnaSpot.name);
      assert.ok(res.cards.length > 0);
    });

    await test('named city resolves Shillong even if traveler coords are in Patna, including Sponsored listing', async () => {
      const res = await executeNearbySearch({
        category: 'food',
        anchor: 'named_place',
        place_name: `ShillongTest_${suffix}`,
        userId: proUser.id,
        incomingLocation: { lat: 25.609, lng: 85.1376, accuracy: 20, timestamp: new Date().toISOString() },
        placesProvider: mockPlaces,
        routingTableFn: mockRoutingTable,
        geocodeFn: mockGeocode,
      });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.anchor, 'named_place');
      const sponsored = res.cards.find((c) => c.badge === 'Sponsored');
      assert.ok(sponsored, 'Expected Sponsored Partner listing in named city results');
    });

    await test('stale location (>10m) and location denied/unavailable return helpful fallback prompt', async () => {
      const staleRes = await executeNearbySearch({
        category: 'food',
        anchor: 'current_location',
        userId: freeUser.id,
        incomingLocation: { lat: 25.6, lng: 85.1, accuracy: 20, timestamp: new Date(Date.now() - 15 * 60 * 1000).toISOString() },
        skipQuotaCheck: true,
      });
      assert.strictEqual(staleRes.locationStatus, 'stale_location');
      assert.strictEqual(staleRes.needsLocationAction, true);
      assert.strictEqual(staleRes.cards.length, 0);

      const deniedRes = await executeNearbySearch({
        category: 'food',
        anchor: 'current_location',
        userId: freeUser.id,
        incomingLocation: null,
        skipQuotaCheck: true,
      });
      assert.strictEqual(deniedRes.locationStatus, 'location_unavailable');
      assert.strictEqual(deniedRes.needsLocationAction, true);
    });

    await test('no results and radius widening (2 -> 5 km) work cleanly', async () => {
      const widenedRes = await executeNearbySearch({
        category: 'atm',
        anchor: 'current_location',
        userId: proUser.id,
        incomingLocation: { lat: 25.609, lng: 85.1376, accuracy: 15, timestamp: new Date().toISOString() },
        placesProvider: mockPlaces,
        routingTableFn: mockRoutingTable,
      });
      assert.strictEqual(widenedRes.widenedFromKm, 2);
      assert.strictEqual(widenedRes.searchedRadiusKm, 5);
      assert.ok(widenedRes.answer.includes('widened'));

      const noneRes = await executeNearbySearch({
        category: 'toilet',
        anchor: 'current_location',
        userId: proUser.id,
        incomingLocation: { lat: 25.609, lng: 85.1376, accuracy: 15, timestamp: new Date().toISOString() },
        placesProvider: mockPlaces,
        routingTableFn: mockRoutingTable,
      });
      assert.strictEqual(noneRes.noResults, true);
      assert.strictEqual(noneRes.cards.length, 0);
    });

    await test('provider failure does not crash and falls back cleanly', async () => {
      const failingProvider = {
        name: 'broken_overpass',
        async searchNearby() {
          throw new Error('504 Gateway Timeout around 25.6090, 85.1376');
        },
      };
      const res = await executeNearbySearch({
        category: 'atm',
        anchor: 'current_location',
        userId: proUser.id,
        incomingLocation: { lat: 25.609, lng: 85.1376, accuracy: 15, timestamp: new Date().toISOString() },
        placesProvider: failingProvider,
        routingTableFn: mockRoutingTable,
      });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.providerFailed, true);
      assert.strictEqual(res.noResults, true);
      assert.strictEqual(res.answer.includes('25.6090'), false);
    });

    await test('hospital search skips diet/budget filters and ranks strictly by travel time', async () => {
      const res = await executeNearbySearch({
        category: 'hospital',
        anchor: 'current_location',
        userId: freeUser.id, // Veg diet set, max_price ignored too
        max_price: 100,
        incomingLocation: { lat: 25.609, lng: 85.1376, accuracy: 15, timestamp: new Date().toISOString() },
        placesProvider: mockPlaces,
        routingTableFn: mockRoutingTable,
        skipQuotaCheck: true,
      });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.cards.length, 2);
      assert.strictEqual(res.cards[0].name, 'Nearest Emergency Clinic'); // Not filtered out despite diet:vegetarian=no, ranked 1st by 3 min travel time
      assert.strictEqual(res.cards[0].travelTimeMinutes, 3);
      assert.strictEqual(res.cards[0].dietStatus, null);
    });

    await test('FREE daily limit (10/day) blocks 11th search & keeps paid VTM/Kora features 402-gated', async () => {
      const freeLimitRes = makeRes();
      // Non-nearby VTM query still returns 402 for FREE user with a trip, or check Kora paid query:
      await chatWithAssistant(
        {
          user: { userId: freeUser.id },
          headers: {},
          body: { message: 'Generate a detailed packing list and budget table for my trip', tripId: tripWithStops.id },
        },
        freeLimitRes
      );
      assert.strictEqual(freeLimitRes.statusCode, 402);
      assert.strictEqual(freeLimitRes.body.upgradeRequired, true);

      // Simulate 10 completed free nearby searches today
      const currentUsed = await prisma.analyticsEvent.count({
        where: { userId: freeUser.id, eventType: 'nearby_search_executed' },
      });
      for (let i = currentUsed; i < VTM_LIVE_CONFIG.freeNearbySearchesPerDay; i++) {
        await prisma.analyticsEvent.create({
          data: { userId: freeUser.id, eventType: 'nearby_search_executed', metadata: { category: 'food' } },
        });
      }

      const blocked = await runSharedNearbyChat({
        message: 'Koi achhi jagah khane ke liye?',
        userId: freeUser.id,
        incomingLocation: { lat: 25.91, lng: 91.99, accuracy: 20, timestamp: new Date().toISOString() },
        useAiToolCalling: false,
      });
      assert.strictEqual(blocked.limitReached, true);
      assert.strictEqual(blocked.cards.length, 0);
    });

    await test('external call cap stops Overpass calls and limits to Travenic DB results', async () => {
      const existingExt = await prisma.analyticsEvent.count({
        where: { eventType: 'external_places_api_call' },
      });
      const dummyEvents = [];
      for (let i = existingExt; i < VTM_LIVE_CONFIG.externalPlacesDailyLimit; i++) {
        dummyEvents.push({ userId: proUser.id, eventType: 'external_places_api_call', metadata: { testCap: suffix } });
      }
      if (dummyEvents.length > 0) {
        await prisma.analyticsEvent.createMany({ data: dummyEvents });
      }

      let externalWasCalled = false;
      const spyProvider = {
        name: 'spy',
        async searchNearby() {
          externalWasCalled = true;
          return { places: [] };
        },
      };

      const res = await executeNearbySearch({
        category: 'food',
        anchor: 'current_location',
        userId: proUser.id,
        incomingLocation: { lat: 25.5788, lng: 91.8933, accuracy: 15, timestamp: new Date().toISOString() },
        placesProvider: spyProvider,
        routingTableFn: mockRoutingTable,
      });
      assert.strictEqual(externalWasCalled, false);
      assert.strictEqual(res.externalCapReached, true);
      assert.ok(res.answer.toLowerCase().includes('cap') || res.answer.toLowerCase().includes('limited'));

      await prisma.analyticsEvent.deleteMany({ where: { metadata: { path: ['testCap'], equals: suffix } } });
    });

    await test('shared Groq tool-calling sends zero coordinates to LLM when search_nearby executes', async () => {
      let llmSawCoords = false;
      let capturedBodies = [];

      const out = await runSharedNearbyChat({
        message: `Koi achhi jagah khane ke liye near ShillongTest_${suffix}?`,
        userId: proUser.id,
        placesProvider: mockPlaces,
        routingTableFn: mockRoutingTable,
        geocodeFn: mockGeocode,
        groqChatFn: async (messages, opts) => {
          return callGroqChatWithTools(messages, {
            ...opts,
            tools: [SEARCH_NEARBY_TOOL],
            httpPost: async (_url, body) => {
              capturedBodies.push(body);
              const str = JSON.stringify(body);
              if (str.includes('25.5788') || str.includes('91.8933') || str.includes('"lat"') || str.includes('"lng"')) {
                llmSawCoords = true;
              }
              if (capturedBodies.length === 1) {
                return {
                  data: {
                    choices: [{
                      message: {
                        role: 'assistant',
                        tool_calls: [{
                          id: 'tc_1',
                          function: {
                            name: 'search_nearby',
                            arguments: JSON.stringify({
                              category: 'food',
                              anchor: 'named_place',
                              place_name: `ShillongTest_${suffix}`,
                              open_now: false,
                            }),
                          },
                        }],
                      },
                    }],
                    usage: { prompt_tokens: 10, completion_tokens: 5 },
                  },
                };
              }
              return {
                data: {
                  choices: [{ message: { content: 'Shillong mein yeh verified options hain!' } }],
                  usage: { prompt_tokens: 20, completion_tokens: 10 },
                },
              };
            },
          });
        },
      });

      assert.strictEqual(llmSawCoords, false, 'Raw coordinates must never reach Groq request payload');
      assert.strictEqual(out.ok, true);
      assert.ok(out.cards.length > 0);
      assert.ok(out.answer.includes('Shillong'));
    });

    await test('VTM & Kora endpoints share nearby search and Add-to-plan requires explicit confirmation', async () => {
      const noConfirmRes = makeRes();
      await confirmAddNearbyToPlan(
        { user: { userId: proUser.id }, body: { tripId: tripWithStops.id, place: { name: 'Cafe' } } },
        noConfirmRes
      );
      assert.strictEqual(noConfirmRes.statusCode, 400);
      assert.strictEqual(noConfirmRes.body.code, 'CONFIRMATION_REQUIRED');

      const confirmRes = makeRes();
      await confirmAddNearbyToPlan(
        {
          user: { userId: proUser.id },
          body: {
            confirmed: true,
            tripId: tripWithStops.id,
            place: { name: 'Street Biryani Corner', category: 'food', spotId: null, reason: '5 min drive' },
          },
        },
        confirmRes
      );
      assert.strictEqual(confirmRes.statusCode, 200);
      assert.strictEqual(confirmRes.body.added, true);
      assert.strictEqual(confirmRes.body.block.title, 'Street Biryani Corner');

      // Also check VTM chat works for FREE user when reset quota < 10 and no active trip
      await prisma.analyticsEvent.deleteMany({ where: { userId: freeUser.id, eventType: 'nearby_search_executed' } });
      const vtmRes = makeRes();
      await chat(
        {
          user: { userId: freeUser.id },
          headers: {},
          body: {
            message: 'hospital near me',
            location: null,
          },
        },
        vtmRes
      );
      assert.strictEqual(vtmRes.statusCode, 200);
      assert.strictEqual(vtmRes.body.needsLocationAction, true);

      // Search more pagination endpoint check
      const moreRes = makeRes();
      await searchNearbyMore(
        { user: { userId: proUser.id }, body: { category: 'spot', anchor: 'named_place', place_name: `ShillongTest_${suffix}`, offset: 0 } },
        moreRes
      );
      assert.strictEqual(moreRes.statusCode, 200);
    });
  } finally {
    // Cleanup synthetic cap events and fixtures
    await prisma.analyticsEvent.deleteMany({ where: { metadata: { path: ['testCap'], equals: suffix } } }).catch(() => {});
    if (tripWithStops) {
      await prisma.trip.delete({ where: { id: tripWithStops.id } }).catch(() => {});
    }
    for (const u of [freeUser, proUser]) {
      if (u) {
        await prisma.analyticsEvent.deleteMany({ where: { userId: u.id } }).catch(() => {});
        await prisma.user.delete({ where: { id: u.id } }).catch(() => {});
      }
    }
    if (shillongDest) await prisma.destination.delete({ where: { id: shillongDest.id } }).catch(() => {});
    if (patnaDest) await prisma.destination.delete({ where: { id: patnaDest.id } }).catch(() => {});
    if (testState) await prisma.state.delete({ where: { id: testState.id } }).catch(() => {});
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
