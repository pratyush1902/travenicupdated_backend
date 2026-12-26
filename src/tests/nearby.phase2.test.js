/**
 * Phase 2 DB-Only Verified Places Tests:
 * - Zero calls to external places services (Overpass, Nominatim, Google) even if env keys exist
 * - Destination / Zone / Place / TravelSpot / ExclusiveListing city & area lookup
 * - Tourist spots excluded from food/atm/fuel/toilet/pharmacy/hospital; (0,0) excluded everywhere
 * - Weekly openingHours, open24Hours, dietTags ("Not confirmed"), Sponsored listing coords & hours
 * - Uncached OSRM table travel times + straight-line "approx" fallback when OSRM fails
 * - No-result message ("I don't have a verified place for this nearby yet"), Open in Maps link,
 *   zero AI gap-fill, zero-coord category+destination demand analytics
 * - Hospital always returns 112 emergency number + Open in Maps link (with and without results)
 * - FREE daily limit (10/day), zero-coord Groq payload, shared VTM & Kora + Add-to-Plan confirmation
 * Run: node src/tests/nearby.phase2.test.js
 */
require('dotenv').config();

const assert = require('assert');
const crypto = require('crypto');
const axios = require('axios');
const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const { OverpassPlacesProvider } = require('../services/places/overpassPlaces.provider');
const { createPlacesProvider } = require('../services/places/placesProvider.factory');
const { getNearbyTravelTimesTable } = require('../services/routing.service');
const {
  MODEL_CHAIN,
  supportsToolCalling,
  callGroqChatWithTools,
  SEARCH_NEARBY_TOOL,
} = require('../services/ai.service');
const { getDestinationTimezone } = require('../utils/destinationTimezone');
const { evaluatePlaceOpeningStatus, hasOpeningHoursData } = require('../utils/openingHours');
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
  console.log('\nPhase 2 DB-Only Verified Places & Nearby Search Tests\n');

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
    assert.strictEqual(calledModels.includes('allam-2-7b'), false);
    assert.deepStrictEqual(calledModels, ['openai/gpt-oss-120b']);
    assert.strictEqual(res.answer, 'Done');
  });

  await test('destinationTimezone never defaults non-India destinations to Asia/Kolkata', () => {
    assert.strictEqual(getDestinationTimezone({ destinationName: 'Patna', stateName: 'Bihar' }), 'Asia/Kolkata');
    assert.strictEqual(getDestinationTimezone({ destinationName: 'Tokyo', country: 'Japan' }), 'Asia/Tokyo');
    const londonTz = getDestinationTimezone({ destinationName: 'London', lat: 51.5072, lng: -0.1276 });
    assert.notStrictEqual(londonTz, 'Asia/Kolkata');
  });

  await test('openingHours handles weekly JSON, open24Hours, and unknown ("Call to confirm")', () => {
    const fixedDate = new Date('2026-12-26T06:00:00.000Z'); // Saturday 11:30 AM IST
    const openWeekly = evaluatePlaceOpeningStatus({
      openingHours: { sat: '09:00-22:00', sun: 'closed' },
      timeZone: 'Asia/Kolkata',
      now: fixedDate,
    });
    assert.strictEqual(openWeekly.status, 'OPEN');

    const alwaysOpen = evaluatePlaceOpeningStatus({ open24Hours: true });
    assert.strictEqual(alwaysOpen.status, 'OPEN');
    assert.strictEqual(alwaysOpen.label, 'Open 24 hours');

    const unknown = evaluatePlaceOpeningStatus({ openingHours: null, timeZone: 'Asia/Kolkata' });
    assert.strictEqual(unknown.status, 'UNKNOWN');
    assert.strictEqual(unknown.label, 'Call to confirm');

    assert.strictEqual(hasOpeningHoursData({ open24Hours: true }), true);
    assert.strictEqual(hasOpeningHoursData({ openingHours: { mon: '09:00-18:00' } }), true);
    assert.strictEqual(hasOpeningHoursData({ openingHours: null, open24Hours: false }), false);
  });

  await test('openingHours handles ranges crossing midnight (18:00-02:00) cleanly across weekday spillover', () => {
    // Dec 28, 2026 = Monday IST, Dec 29, 2026 = Tuesday IST
    const monBeforeOpen = new Date('2026-12-28T12:00:00.000Z'); // Mon 17:30 IST
    const monLateNight = new Date('2026-12-28T18:00:00.000Z');  // Mon 23:30 IST
    const tueAfterMidnight = new Date('2026-12-28T19:45:00.000Z'); // Tue 01:15 IST (from Mon shift!)
    const tueAfterClose = new Date('2026-12-28T21:00:00.000Z');    // Tue 02:30 IST

    const cases = [
      { openingHours: { mon: '18:00-02:00', tue: 'closed' }, timeZone: 'Asia/Kolkata' },
      { openingHours: 'Mo 18:00-02:00; Tu off', timeZone: 'Asia/Kolkata' },
      { openingTime: '18:00', closingTime: '02:00', closedDays: ['Tuesday'], timeZone: 'Asia/Kolkata' },
    ];

    for (const entry of cases) {
      assert.strictEqual(evaluatePlaceOpeningStatus({ ...entry, now: monBeforeOpen }).status, 'CLOSED', 'Mon 17:30 must be CLOSED');
      assert.strictEqual(evaluatePlaceOpeningStatus({ ...entry, now: monLateNight }).status, 'OPEN', 'Mon 23:30 must be OPEN');
      assert.strictEqual(evaluatePlaceOpeningStatus({ ...entry, now: tueAfterMidnight }).status, 'OPEN', 'Tue 01:15 spillover from Mon 18:00-02:00 must stay OPEN even when Tue is closed');
      assert.strictEqual(evaluatePlaceOpeningStatus({ ...entry, now: tueAfterClose }).status, 'CLOSED', 'Tue 02:30 must be CLOSED');
    }
  });

  await test('diet check never infers and labels unknown diet places as "Not confirmed"', () => {
    const unknownDiet = evaluateDietStatus('veg', { dietTags: [] });
    assert.strictEqual(unknownDiet.compatible, true);
    assert.strictEqual(unknownDiet.dietStatus, 'Not confirmed');

    const confirmedVeg = evaluateDietStatus('veg', { dietTags: ['veg'] });
    assert.strictEqual(confirmedVeg.compatible, true);
    assert.strictEqual(confirmedVeg.dietStatus, 'Vegetarian confirmed');

    const nonVeg = evaluateDietStatus('veg', { dietTags: ['non_veg'] });
    assert.strictEqual(nonVeg.compatible, false);
  });

  await test('getNearbyTravelTimesTable uses ONE uncached OSRM table request and falls back to straight-line "approx"', async () => {
    const beforeRouteCount = await prisma.travelRoute.count();
    let httpCalls = 0;
    let capturedUrl = '';

    const tableRes = await getNearbyTravelTimesTable(
      { lat: 25.5788, lng: 91.8933 },
      [
        { key: 'p1', lat: 25.581, lng: 91.895 },
        { key: 'p2', lat: 25.595, lng: 91.91 },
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
    assert.strictEqual(tableRes.results.get('p1').travelTimeMinutes, 2);
    assert.strictEqual(tableRes.results.get('p1').travelMode, 'driving');

    // When OSRM fails -> straight-line distance marked approx, travelTimeMinutes null (no guessed drive minutes)
    const fallbackRes = await getNearbyTravelTimesTable(
      { lat: 25.5788, lng: 91.8933 },
      [{ key: 'p1', lat: 25.595, lng: 91.91 }],
      {
        httpGet: async () => {
          throw new Error('OSRM offline');
        },
      }
    );
    assert.strictEqual(fallbackRes.osrmUsed, false);
    assert.strictEqual(fallbackRes.results.get('p1').travelMode, 'approx');
    assert.strictEqual(fallbackRes.results.get('p1').travelTimeMinutes, null);
    assert.ok(fallbackRes.results.get('p1').distanceKm > 0);

    const afterRouteCount = await prisma.travelRoute.count();
    assert.strictEqual(afterRouteCount, beforeRouteCount);
  });

  await test('createPlacesProvider enforces db_only even if env requests external provider', async () => {
    const prevProvider = process.env.PLACES_PROVIDER;
    try {
      process.env.PLACES_PROVIDER = 'overpass';
      const p = createPlacesProvider();
      assert.strictEqual(p.name, 'db_only');
      process.env.PLACES_PROVIDER = 'google';
      const p2 = createPlacesProvider();
      assert.strictEqual(p2.name, 'db_only');
    } finally {
      if (prevProvider === undefined) delete process.env.PLACES_PROVIDER;
      else process.env.PLACES_PROVIDER = prevProvider;
    }
  });

  await test('deduplicatePlaces merges records cleanly by name and distance', () => {
    const out = deduplicatePlaces([
      { id: 'ex1', source: 'travenic_sponsored', sourceId: 'ex1', name: 'Cafe Shillong', lat: 25.575, lng: 91.891, isSponsored: true, badge: 'Sponsored' },
      { id: 'pl1', source: 'travenic_place', sourceId: 'pl1', name: 'Cafe Shillong Heritage', lat: 25.5752, lng: 91.8911, openingHours: { mon: '09:00-22:00' }, isSponsored: false },
    ]);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].isSponsored, true);
    assert.deepStrictEqual(out[0].openingHours, { mon: '09:00-22:00' });
  });

  // ─── Integration Tests (DB-Only + Zero External Places Proof) ────────────

  const suffix = crypto.randomUUID().slice(0, 8);
  let freeUser = null;
  let proUser = null;
  let testState = null;
  let shillongDest = null;
  let patnaDest = null;
  let policeBazarZone = null;
  let shillongSpot = null;
  let zeroCoordSpot = null;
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
    policeBazarZone = await prisma.zone.create({
      data: { name: `Police Bazar ${suffix}`, destinationId: shillongDest.id },
    });

    // Tourist spot (market tagged 'food') - must NEVER appear for food/atm/fuel/toilet/pharmacy/hospital!
    shillongSpot = await prisma.travelSpot.create({
      data: {
        name: `Tourist Viewpoint ${suffix}`,
        slug: `tourist-vp-${suffix}`,
        type: 'market',
        tags: ['food', 'cafe'],
        latitude: 25.91,
        longitude: 91.99,
        openingTime: '08:00',
        closingTime: '22:00',
        entryFee: 20,
        destinationId: shillongDest.id,
        zoneId: policeBazarZone.id,
      },
    });
    // Explicit (0,0) spot - must NEVER be returned or skew destination center!
    zeroCoordSpot = await prisma.travelSpot.create({
      data: {
        name: `Zero Coord Ghost ${suffix}`,
        slug: `zero-ghost-${suffix}`,
        type: 'park',
        latitude: 0,
        longitude: 0,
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

    // Verified Place records in ShillongTest (25.91, 91.99)
    await prisma.place.createMany({
      data: [
        {
          name: `Street Veg Corner ${suffix}`,
          category: 'food',
          destinationId: shillongDest.id,
          zoneId: policeBazarZone.id,
          latitude: 25.912,
          longitude: 91.992,
          address: 'Police Bazar Lane',
          openingHours: null, // Unknown hours -> Call to confirm
          open24Hours: false,
          priceForOne: 180,
          dietTags: [], // Unknown diet -> Not confirmed
          source: 'manual',
          verifiedAt: new Date(),
          isActive: true,
        },
        {
          name: `NonVeg Grill House ${suffix}`,
          category: 'food',
          destinationId: shillongDest.id,
          latitude: 25.911,
          longitude: 91.991,
          open24Hours: true,
          priceForOne: 450,
          dietTags: ['non_veg'], // Excluded for explicit veg user
          source: 'manual',
          verifiedAt: new Date(),
          isActive: true,
        },
        {
          name: `Zero Coord Food ${suffix}`,
          category: 'food',
          destinationId: shillongDest.id,
          latitude: 0,
          longitude: 0, // Must be excluded!
          open24Hours: true,
          isActive: true,
        },
        {
          name: `City Far Hospital ${suffix}`,
          category: 'hospital',
          destinationId: shillongDest.id,
          latitude: 25.922,
          longitude: 92.002,
          open24Hours: true,
          dietTags: ['veg'],
          verifiedAt: new Date(),
          isActive: true,
        },
        {
          name: `Nearest Clinic 24x7 ${suffix}`,
          category: 'hospital',
          destinationId: shillongDest.id,
          latitude: 25.911,
          longitude: 91.991,
          open24Hours: true,
          dietTags: ['non_veg'], // Healthcare skips diet & budget!
          verifiedAt: new Date(),
          isActive: true,
        },
        {
          name: `Airport Road ATM ${suffix}`,
          category: 'atm',
          destinationId: patnaDest.id,
          latitude: 25.642, // ~3.8 km from 25.609 -> hits 5 km widening step!
          longitude: 85.145,
          open24Hours: true,
          verifiedAt: new Date(),
          isActive: true,
        },
        {
          name: `Unverified Place Ghost ${suffix}`,
          category: 'food',
          destinationId: shillongDest.id,
          zoneId: policeBazarZone.id,
          latitude: 25.9102,
          longitude: 91.9902,
          address: 'Hidden St',
          openingHours: null,
          open24Hours: true,
          priceForOne: 120,
          dietTags: ['veg'],
          source: 'csv_import',
          verifiedAt: null,
          isActive: true,
        },
      ],
    });

    // Verified ExclusiveListing WITH coordinates & weekly openingHours
    await prisma.exclusiveListing.create({
      data: {
        id: `excl_${suffix}`,
        name: `Partner Dhaba ${suffix}`,
        category: 'FOOD',
        destinationId: shillongDest.id,
        shortDescription: 'Curated local partner',
        address: 'Main Market',
        latitude: 25.9105,
        longitude: 91.9905,
        openingHours: {
          mon: '08:00-23:00',
          tue: '08:00-23:00',
          wed: '08:00-23:00',
          thu: '08:00-23:00',
          fri: '08:00-23:00',
          sat: '08:00-23:00',
          sun: '08:00-23:00',
        },
        open24Hours: false,
        price: '₹350',
        rating: 4.8,
        verifiedAt: new Date(),
        isActive: true,
        updatedAt: new Date(),
      },
    });

    // Unverified ExclusiveListing WITH coordinates -> MUST remain hidden from search_nearby!
    await prisma.exclusiveListing.create({
      data: {
        id: `excl_unv_${suffix}`,
        name: `Unverified Partner Lounge ${suffix}`,
        category: 'FOOD',
        destinationId: shillongDest.id,
        shortDescription: 'Pending verification',
        address: 'Back Lane',
        latitude: 25.9106,
        longitude: 91.9906,
        open24Hours: true,
        verifiedAt: null,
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
      data: { tripId: tripWithStops.id, dayNumber: 1, date: today, destinationId: patnaDest.id },
    });
    const itSlot = await prisma.slot.create({
      data: { dayId: itDay.id, slotType: 'AFTERNOON', startTime: '12:00', endTime: '23:30', position: 1 },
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
        title: `Patna Next Stop ${suffix}`,
        status: 'CONFIRMED',
      },
    });

    const mockRoutingTable = async (origin, candidates) => {
      const results = new Map();
      candidates.forEach((c, idx) => {
        const keyStr = String(c?.key || '');
        const isNearestHospital = keyStr.includes('place:');
        const mins = keyStr.includes('excl_') ? 3 : isNearestHospital && c.lat < 25.92 ? 4 : 12 + idx * 4;
        results.set(c.key, { distanceKm: 1.1, travelTimeMinutes: mins, travelMode: 'driving' });
      });
      return { results, provider: 'mock_osrm', osrmUsed: true };
    };

    await test('PROVES no external places service (Overpass or Nominatim) is called on live or named searches', async () => {
      const origGet = axios.get;
      const origPost = axios.post;
      const origOverpass = OverpassPlacesProvider.prototype.searchNearby;
      const externalUrlsHit = [];

      axios.get = async (url, ...rest) => {
        if (/overpass|nominatim|places\.googleapis/i.test(String(url))) {
          externalUrlsHit.push(url);
          throw new Error(`FORBIDDEN EXTERNAL GET: ${url}`);
        }
        return origGet.call(axios, url, ...rest);
      };
      axios.post = async (url, ...rest) => {
        if (/overpass|nominatim|places\.googleapis/i.test(String(url))) {
          externalUrlsHit.push(url);
          throw new Error(`FORBIDDEN EXTERNAL POST: ${url}`);
        }
        return origPost.call(axios, url, ...rest);
      };
      OverpassPlacesProvider.prototype.searchNearby = async () => {
        externalUrlsHit.push('OverpassPlacesProvider');
        throw new Error('OverpassPlacesProvider must NEVER be called');
      };

      try {
        const cityRes = await executeNearbySearch({
          category: 'food',
          anchor: 'named_place',
          place_name: `ShillongTest_${suffix}`,
          userId: freeUser.id,
          routingTableFn: mockRoutingTable,
        });
        assert.strictEqual(cityRes.ok, true);
        assert.ok(cityRes.cards.length >= 2);

        const zoneRes = await executeNearbySearch({
          category: 'spot',
          anchor: 'named_place',
          place_name: `Police Bazar ${suffix}`,
          userId: proUser.id,
          routingTableFn: mockRoutingTable,
        });
        assert.strictEqual(zoneRes.ok, true);
        assert.strictEqual(zoneRes.cards.some((c) => c.name === shillongSpot.name), true);

        const gpsRes = await executeNearbySearch({
          category: 'food',
          anchor: 'current_location',
          userId: freeUser.id,
          incomingLocation: { lat: 25.91, lng: 91.99, accuracy: 20, timestamp: new Date().toISOString() },
          routingTableFn: mockRoutingTable,
        });
        assert.strictEqual(gpsRes.ok, true);

        assert.strictEqual(externalUrlsHit.length, 0, `External calls detected: ${externalUrlsHit.join(', ')}`);
      } finally {
        axios.get = origGet;
        axios.post = origPost;
        OverpassPlacesProvider.prototype.searchNearby = origOverpass;
      }
    });

    await test('excludes Tourist Spots from food/utility searches AND excludes (0,0) records everywhere', async () => {
      const foodRes = await executeNearbySearch({
        category: 'food',
        anchor: 'current_location',
        userId: freeUser.id,
        incomingLocation: { lat: 25.91, lng: 91.99, accuracy: 15, timestamp: new Date().toISOString() },
        routingTableFn: mockRoutingTable,
      });
      assert.strictEqual(foodRes.ok, true);
      assert.strictEqual(foodRes.cards.some((c) => c.name === shillongSpot.name), false, 'TravelSpot must NEVER appear in food');
      assert.strictEqual(foodRes.cards.some((c) => c.name.includes('Zero Coord')), false, '(0,0) must NEVER appear');
      assert.strictEqual(foodRes.cards.some((c) => c.name.includes('NonVeg Grill House')), false, 'veg preference excludes non_veg');
      assert.strictEqual(foodRes.cards.some((c) => c.name.includes('Unverified Place Ghost')), false, 'Unverified Place (verifiedAt=null) must remain hidden');
      assert.strictEqual(foodRes.cards.some((c) => c.name.includes('Unverified Partner Lounge')), false, 'Unverified ExclusiveListing (verifiedAt=null) must remain hidden');

      const streetCard = foodRes.cards.find((c) => c.name === `Street Veg Corner ${suffix}`);
      assert.ok(streetCard, 'Expected verified Place card');
      assert.strictEqual(streetCard.openStatusText, 'Call to confirm');
      assert.strictEqual(streetCard.dietStatus, 'Not confirmed');

      const sponsored = foodRes.cards.find((c) => c.badge === 'Sponsored');
      assert.ok(sponsored, 'Expected Sponsored Partner Dhaba with coords & hours');
      assert.ok(typeof sponsored.lat === 'number' && typeof sponsored.lng === 'number');

      for (const utilCat of ['atm', 'fuel', 'toilet', 'pharmacy', 'hospital']) {
        const uRes = await executeNearbySearch({
          category: utilCat,
          anchor: 'current_location',
          userId: proUser.id,
          incomingLocation: { lat: 25.91, lng: 91.99, accuracy: 15, timestamp: new Date().toISOString() },
          routingTableFn: mockRoutingTable,
        });
        assert.strictEqual(uRes.cards.some((c) => c.name === shillongSpot.name), false, `TravelSpot leaked into ${utilCat}`);
        assert.strictEqual(uRes.cards.some((c) => c.name === zeroCoordSpot.name), false, `zeroCoordSpot leaked into ${utilCat}`);
      }
    });

    await test('OSRM failure falls back strictly to straight-line distance marked "approx" (no guessed minutes)', async () => {
      const approxRouting = async (origin, candidates) =>
        getNearbyTravelTimesTable(origin, candidates, {
          httpGet: async () => {
            throw new Error('OSRM down');
          },
        });

      const res = await executeNearbySearch({
        category: 'food',
        anchor: 'current_location',
        userId: proUser.id,
        incomingLocation: { lat: 25.91, lng: 91.99, accuracy: 20, timestamp: new Date().toISOString() },
        routingTableFn: approxRouting,
      });
      assert.strictEqual(res.osrmUsed, false);
      assert.ok(res.cards.length > 0);
      assert.strictEqual(res.cards[0].travelTimeMinutes, null);
      assert.strictEqual(res.cards[0].travelMode, 'approx');
      assert.ok(res.cards[0].travelTimeText.includes('(approx)'));
    });

    await test('near hotel and near next stop resolve strictly via DB without Nominatim', async () => {
      const ctx = {
        trip: tripWithStops,
        destinationId: patnaDest.id,
        destinationName: patnaDest.name,
        blocks: [{ type: 'SPOT', spotId: patnaSpot.id, title: patnaSpot.name, startTime: '23:45', visited: false }],
        nextBlock: { type: 'SPOT', spotId: patnaSpot.id, title: patnaSpot.name, startTime: '23:45' },
      };
      const hotelRes = await executeNearbySearch({
        category: 'atm',
        anchor: 'hotel',
        userId: proUser.id,
        ctx,
        routingTableFn: mockRoutingTable,
      });
      assert.strictEqual(hotelRes.ok, true);
      assert.strictEqual(hotelRes.anchor, 'hotel');
      assert.strictEqual(hotelRes.widenedFromKm, 2);
      assert.strictEqual(hotelRes.searchedRadiusKm, 5);
      assert.strictEqual(hotelRes.cards[0].name, `Airport Road ATM ${suffix}`);

      const nextRes = await executeNearbySearch({
        category: 'atm',
        anchor: 'next_stop',
        userId: proUser.id,
        ctx,
        routingTableFn: mockRoutingTable,
      });
      assert.strictEqual(nextRes.ok, true);
      assert.strictEqual(nextRes.anchorLabel, patnaSpot.name);
      assert.strictEqual(nextRes.cards[0].name, `Airport Road ATM ${suffix}`);
    });

    await test('nothing found returns exact message, Open in Maps link, zero AI gap-fill, and logs coord-free demand gap', async () => {
      const noneRes = await executeNearbySearch({
        category: 'toilet',
        anchor: 'named_place',
        place_name: `ShillongTest_${suffix}`,
        userId: proUser.id,
        routingTableFn: mockRoutingTable,
      });
      assert.strictEqual(noneRes.noResults, true);
      assert.strictEqual(noneRes.cards.length, 0);
      assert.ok(noneRes.answer.includes("I don't have a verified place for this nearby yet"));
      assert.ok(noneRes.openInMapsUrl.startsWith('https://www.google.com/maps/search/'));
      assert.strictEqual(/25\.91|91\.99|25\.5|91\.8|\d+\.\d+,\d+\.\d+/.test(noneRes.openInMapsUrl), false, 'Open in Maps URL must NEVER contain GPS coordinates');
      assert.ok(decodeURIComponent(noneRes.openInMapsUrl).includes('in ShillongTest_'));

      // Check analytics event stored ONLY category & destination, ZERO coordinates
      const gapEvent = await prisma.analyticsEvent.findFirst({
        where: { userId: proUser.id, eventType: 'nearby_search_no_results' },
        orderBy: { createdAt: 'desc' },
      });
      assert.ok(gapEvent);
      assert.strictEqual(gapEvent.metadata.category, 'toilet');
      assert.strictEqual(gapEvent.metadata.destinationId, shillongDest.id);
      assert.strictEqual(gapEvent.metadata.destinationName, shillongDest.name);
      const rawJson = JSON.stringify(gapEvent.metadata);
      assert.strictEqual(/25\.91|91\.99|"lat"|"lng"|"latitude"|"longitude"/i.test(rawJson), false);

      // Even if Groq tries to hallucinate places from memory on noResults, server blocks it completely!
      const chatRes = await runSharedNearbyChat({
        message: `public toilet in ShillongTest_${suffix}`,
        userId: proUser.id,
        groqChatFn: async (messages, opts) => {
          return callGroqChatWithTools(messages, {
            ...opts,
            tools: [SEARCH_NEARBY_TOOL],
            httpPost: async (_u, body) => {
              if (body.tools) {
                return {
                  data: {
                    choices: [{
                      message: {
                        role: 'assistant',
                        tool_calls: [{
                          id: 'tc_gap',
                          function: {
                            name: 'search_nearby',
                            arguments: JSON.stringify({
                              category: 'toilet',
                              anchor: 'named_place',
                              place_name: `ShillongTest_${suffix}`,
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
                  choices: [{ message: { content: 'Try Police Bazar Public Toilet #1, it is always open!' } }],
                  usage: { prompt_tokens: 10, completion_tokens: 10 },
                },
              };
            },
          });
        },
      });
      assert.strictEqual(chatRes.answer.includes('Police Bazar Public Toilet'), false, 'Hallucinated place must be suppressed!');
      assert.ok(chatRes.answer.includes("I don't have a verified place for this nearby yet"));
      assert.ok(chatRes.searchMeta.openInMapsUrl);
    });

    await test('hospital always shows 112 + Open in Maps even when verified hospitals exist AND skips diet/budget', async () => {
      // Case A: Hospitals found
      const foundHosp = await executeNearbySearch({
        category: 'hospital',
        anchor: 'current_location',
        userId: freeUser.id,
        max_price: 50,
        incomingLocation: { lat: 25.91, lng: 91.99, accuracy: 15, timestamp: new Date().toISOString() },
        routingTableFn: mockRoutingTable,
        skipQuotaCheck: true,
      });
      assert.strictEqual(foundHosp.noResults, false);
      assert.strictEqual(foundHosp.cards.length, 2);
      assert.strictEqual(foundHosp.cards[0].name, `Nearest Clinic 24x7 ${suffix}`);
      assert.strictEqual(foundHosp.emergencyNumber, '112');
      assert.ok(foundHosp.answer.includes('112'));
      assert.ok(foundHosp.openInMapsUrl.startsWith('https://www.google.com/maps/search/'));
      assert.strictEqual(/25\.91|91\.99|\d+\.\d+,\d+\.\d+/.test(foundHosp.openInMapsUrl), false, 'Hospital Open in Maps must use "hospital near me", never GPS coordinates');
      assert.ok(foundHosp.openInMapsUrl.includes('hospital+near+me') || decodeURIComponent(foundHosp.openInMapsUrl).includes('hospital near me'));

      // Case B: No verified hospitals in PatnaTest -> still returns 112 + Open in Maps + verified gap wording!
      const emptyHosp = await executeNearbySearch({
        category: 'hospital',
        anchor: 'named_place',
        place_name: `PatnaTest_${suffix}`,
        userId: proUser.id,
        routingTableFn: mockRoutingTable,
      });
      assert.strictEqual(emptyHosp.noResults, true);
      assert.strictEqual(emptyHosp.emergencyNumber, '112');
      assert.ok(emptyHosp.answer.includes('112'));
      assert.ok(emptyHosp.answer.includes("I don't have a verified place for this nearby yet"));
      assert.ok(emptyHosp.openInMapsUrl.startsWith('https://www.google.com/maps/search/'));
      assert.strictEqual(/25\.609|85\.137|\d+\.\d+,\d+\.\d+/.test(emptyHosp.openInMapsUrl), false);
      assert.ok(decodeURIComponent(emptyHosp.openInMapsUrl).includes(`hospital in PatnaTest_${suffix}`));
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

    await test('FREE daily limit (10/day) blocks 11th search & keeps paid VTM/Kora features 402-gated', async () => {
      const freeLimitRes = makeRes();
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

    await test('shared Groq tool-calling sends zero coordinates to LLM when search_nearby executes', async () => {
      let llmSawCoords = false;
      let capturedBodies = [];

      const out = await runSharedNearbyChat({
        message: `Koi achhi jagah khane ke liye near ShillongTest_${suffix}?`,
        userId: proUser.id,
        routingTableFn: mockRoutingTable,
        groqChatFn: async (messages, opts) => {
          return callGroqChatWithTools(messages, {
            ...opts,
            tools: [SEARCH_NEARBY_TOOL],
            httpPost: async (_url, body) => {
              capturedBodies.push(body);
              const str = JSON.stringify(body);
              if (str.includes('25.91') || str.includes('91.99') || str.includes('"lat"') || str.includes('"lng"')) {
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
                  choices: [{ message: { content: 'ShillongTest mein yeh verified options hain!' } }],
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
            place: { name: `Street Veg Corner ${suffix}`, category: 'food', spotId: null, reason: '4 min drive' },
          },
        },
        confirmRes
      );
      assert.strictEqual(confirmRes.statusCode, 200);
      assert.strictEqual(confirmRes.body.added, true);

      await prisma.analyticsEvent.deleteMany({ where: { userId: freeUser.id, eventType: 'nearby_search_executed' } });
      const vtmRes = makeRes();
      await chat(
        {
          user: { userId: freeUser.id },
          headers: {},
          body: { message: 'hospital near me', location: null },
        },
        vtmRes
      );
      assert.strictEqual(vtmRes.statusCode, 200);
      assert.strictEqual(vtmRes.body.needsLocationAction, true);

      const moreRes = makeRes();
      await searchNearbyMore(
        { user: { userId: proUser.id }, body: { category: 'spot', anchor: 'named_place', place_name: `ShillongTest_${suffix}`, offset: 0 } },
        moreRes
      );
      assert.strictEqual(moreRes.statusCode, 200);
    });
  } finally {
    if (tripWithStops) await prisma.trip.delete({ where: { id: tripWithStops.id } }).catch(() => {});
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
