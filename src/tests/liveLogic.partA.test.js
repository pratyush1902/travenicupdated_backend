/**
 * Part A Live Logic Fixes Tests (NO simulator shortcuts):
 * - Unknown earlier stop visit never marks user RUNNING_LATE; returns "Did you visit [stop]?" (Yes / Skipped / Still going)
 * - visitCheckInLive persists Yes (SpotVisit), Skipped, and Still going properly
 * - OFF_ROUTE never fires before first stop, hotel->stop travel, after last stop, or inter-city transfer day
 * - Free time ranks OPEN strictly ahead of UNKNOWN-hours and never describes UNKNOWN-hour places as open
 * Run: node src/tests/liveLogic.partA.test.js
 */
require('dotenv').config();

const assert = require('assert');
const crypto = require('crypto');
const prisma = require('../config/database');
const {
  evaluate_trip_state,
  evaluateLiveTripForUser,
} = require('../services/tripState.service');
const { executeNearbySearch } = require('../services/nearbySearch.service');
const { visitCheckInLive } = require('../controllers/vtmLive.controller');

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
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
  };
}

function makeOsrmOkTable(minutes = 10, distKm = 2.0) {
  return async (_origin, candidates) => {
    const results = new Map();
    for (const c of candidates) {
      results.set(c.key, { distanceKm: distKm, travelTimeMinutes: minutes, travelMode: 'driving', estimated: false });
    }
    return { results, provider: 'osrm_table', osrmUsed: true };
  };
}

function makeRoadOk(coords) {
  return async (pts) => ({
    ok: true,
    osrmUsed: true,
    durationMinutes: 15,
    distanceKm: 6,
    coordinates: coords || pts.map((p) => [p.lng, p.lat]),
  });
}

function buildTrip({
  todayStr = '2026-12-26',
  blocks = [],
  travelBlocks = [],
  externalBookings = [],
  extraDays = null,
  spotVisits = [],
} = {}) {
  const isoDay = new Date(`${todayStr}T00:00:00.000Z`);
  const allBlocks = [...travelBlocks, ...blocks];
  const defaultDays = [
    {
      id: 'day-1',
      dayNumber: 1,
      date: isoDay,
      destinationId: 'dest-shillong',
      newSlots: [
        {
          id: 'slot-m',
          slotType: 'MORNING',
          position: 0,
          blocks: allBlocks,
        },
      ],
    },
  ];
  return {
    id: 'trip-parta',
    userId: 'user-owner',
    destinationId: 'dest-shillong',
    status: 'ONGOING',
    startDate: isoDay,
    endDate: new Date(isoDay.getTime() + 86400000),
    destination: {
      id: 'dest-shillong',
      name: 'Shillong',
      state: { name: 'Meghalaya', country: 'India' },
    },
    bookings: [],
    externalBookings,
    spotVisits,
    itineraryDays: extraDays || defaultDays,
  };
}

const stopA = {
  id: 'blk-a',
  blockType: 'SPOT',
  spotId: 'spot-a',
  title: 'Heritage Fort',
  startTime: '09:00',
  endTime: '10:30',
  duration: 90,
  orderIndex: 0,
  spot: {
    id: 'spot-a', name: 'Heritage Fort', latitude: 25.5788, longitude: 91.8933,
    openingTime: '08:00', closingTime: '18:00', closedDays: ['none'],
  },
};

const stopB = {
  id: 'blk-b',
  blockType: 'SPOT',
  spotId: 'spot-b',
  title: 'Riverside Bazaar',
  startTime: '14:30',
  endTime: '16:00',
  duration: 90,
  orderIndex: 1,
  spot: {
    id: 'spot-b', name: 'Riverside Bazaar', latitude: 25.5890, longitude: 91.9020,
    openingTime: '09:00', closingTime: '20:00', closedDays: ['none'],
  },
};

async function run() {
  console.log('\nPart A Live Logic Fixes Tests\n');

  await test('Unknown earlier stop visit does NOT mark user late and prompts "Did you visit [stop]?"', async () => {
    const trip = buildTrip({ blocks: [stopA, stopB] });
    // Now = 12:30 IST (stopA ended at 10:30 with unknown visit status; stopB starts 14:30)
    const out = await evaluate_trip_state(
      trip,
      { lat: 25.582, lng: 91.897 }, // not AT_STOP, not OFF_ROUTE
      new Date('2026-12-26T07:00:00Z'), // 12:30 IST
      {
        routingTableFn: makeOsrmOkTable(12, 2.2),
        roadRouteFn: makeRoadOk(),
        nearbySearchFn: async () => ({
          cards: [{ id: 'p1', name: 'Open Corner Bistro', openStatus: 'OPEN', travelTimeMinutes: 8 }],
        }),
      }
    );

    assert.notStrictEqual(out.state, 'RUNNING_LATE', 'Unknown earlier stop visit must NOT trigger RUNNING_LATE');
    assert.strictEqual(out.state, 'FREE_TIME');
    assert.ok(out.visitCheckInPrompt);
    assert.strictEqual(out.visitCheckInPrompt.question, 'Did you visit Heritage Fort?');
    assert.deepStrictEqual(out.visitCheckInPrompt.options, ['Yes', 'Skipped', 'Still going']);
  });

  await test('OFF_ROUTE suppressed before first stop', async () => {
    const trip = buildTrip({ blocks: [stopA, stopB] });
    // User is 15 km away at 08:15 IST BEFORE stopA 09:00
    const out = await evaluate_trip_state(
      trip,
      { lat: 25.72, lng: 92.02 },
      new Date('2026-12-26T02:45:00Z'), // 08:15 IST
      { routingTableFn: makeOsrmOkTable(20, 15), roadRouteFn: makeRoadOk() }
    );
    assert.notStrictEqual(out.state, 'OFF_ROUTE');
    assert.strictEqual(out.offRouteSuppressedReason, 'before_first_stop');
  });

  await test('OFF_ROUTE suppressed after last stop (by time or when all stops resolved)', async () => {
    const trip = buildTrip({ blocks: [stopA, stopB] });
    // 17:15 IST is after stopB 16:00 end
    const afterByTime = await evaluate_trip_state(
      trip,
      { lat: 25.72, lng: 92.02 },
      new Date('2026-12-26T11:45:00Z'), // 17:15 IST
      { routingTableFn: makeOsrmOkTable(20, 15), roadRouteFn: makeRoadOk() }
    );
    assert.notStrictEqual(afterByTime.state, 'OFF_ROUTE');
    assert.strictEqual(afterByTime.offRouteSuppressedReason, 'after_last_stop');

    const allVisitedTrip = buildTrip({
      blocks: [stopA, stopB],
      spotVisits: [{ spotId: 'spot-a' }, { spotId: 'spot-b' }],
    });
    const afterAllVisited = await evaluate_trip_state(
      allVisitedTrip,
      { lat: 25.72, lng: 92.02 },
      new Date('2026-12-26T07:00:00Z'), // 12:30 IST
      { routingTableFn: makeOsrmOkTable(20, 15), roadRouteFn: makeRoadOk() }
    );
    assert.notStrictEqual(afterAllVisited.state, 'OFF_ROUTE');
    assert.strictEqual(afterAllVisited.offRouteSuppressedReason, 'after_last_stop');
  });

  await test('OFF_ROUTE suppressed when travelling between hotel and a stop', async () => {
    // Hotel is 14 km east (25.58, 92.04); user is halfway between hotel and stopA at 09:20 IST (9 km from stopA)
    const hotelTrip = buildTrip({ blocks: [stopA, stopB] });
    const viaCorridor = await evaluate_trip_state(
      hotelTrip,
      { lat: 25.58, lng: 91.97 }, // halfway along hotel<->stopA corridor, ~8 km from stopA and stopB
      new Date('2026-12-26T03:50:00Z'), // 09:20 IST (after first stop start)
      {
        hotelCoords: { lat: 25.58, lng: 92.04 },
        routingTableFn: makeOsrmOkTable(12, 8),
        roadRouteFn: makeRoadOk([[92.04, 25.58], [91.8933, 25.5788]]),
      }
    );
    assert.notStrictEqual(viaCorridor.state, 'OFF_ROUTE');
    assert.strictEqual(viaCorridor.offRouteSuppressedReason, 'hotel_to_stop_travel');

    // Also suppressed via explicit HOTEL transfer block even without coordinates
    const viaBlockTrip = buildTrip({
      blocks: [stopA, stopB],
      travelBlocks: [{
        id: 'tb-hotel',
        blockType: 'TRAVEL',
        title: 'Cab from Pinewood Hotel to Heritage Fort',
        startTime: '08:50',
        endTime: '09:30',
        orderIndex: 0,
      }],
    });
    const viaBlockOut = await evaluate_trip_state(
      viaBlockTrip,
      { lat: 25.72, lng: 92.02 },
      new Date('2026-12-26T03:50:00Z'), // 09:20 IST
      { routingTableFn: makeOsrmOkTable(15, 14), roadRouteFn: makeRoadOk() }
    );
    assert.notStrictEqual(viaBlockOut.state, 'OFF_ROUTE');
    assert.strictEqual(viaBlockOut.offRouteSuppressedReason, 'hotel_to_stop_travel');
  });

  await test('OFF_ROUTE suppressed on a day with planned transfer between cities', async () => {
    const interCityTrip = buildTrip({
      blocks: [stopA, stopB],
      travelBlocks: [{
        id: 'tb-city',
        blockType: 'TRAVEL',
        travelType: 'inter_destination',
        title: 'Drive from Shillong to Cherrapunji',
        startTime: '09:15',
        endTime: '11:30',
        orderIndex: 0,
      }],
    });
    const out1 = await evaluate_trip_state(
      interCityTrip,
      { lat: 25.72, lng: 92.02 },
      new Date('2026-12-26T04:15:00Z'), // 09:45 IST
      { routingTableFn: makeOsrmOkTable(25, 18), roadRouteFn: makeRoadOk() }
    );
    assert.notStrictEqual(out1.state, 'OFF_ROUTE');
    assert.strictEqual(out1.offRouteSuppressedReason, 'planned_city_transfer');

    // Also via confirmed FLIGHT/TRAIN booking on dayNumber=1
    const flightTrip = buildTrip({
      blocks: [stopA, stopB],
      externalBookings: [{
        id: 'eb-flight',
        type: 'FLIGHT',
        title: 'IndiGo 6E-204',
        status: 'CONFIRMED',
        dayNumber: 1,
      }],
    });
    const out2 = await evaluate_trip_state(
      flightTrip,
      { lat: 25.72, lng: 92.02 },
      new Date('2026-12-26T04:15:00Z'),
      { routingTableFn: makeOsrmOkTable(25, 18), roadRouteFn: makeRoadOk() }
    );
    assert.notStrictEqual(out2.state, 'OFF_ROUTE');
    assert.strictEqual(out2.offRouteSuppressedReason, 'planned_city_transfer');
  });

  await test('FREE_TIME ranks known OPEN places first and NEVER calls UNKNOWN-hours places open', async () => {
    const trip = buildTrip({ blocks: [stopA, stopB], spotVisits: [{ spotId: 'spot-a' }] });

    // Intentionally return UNKNOWN card first AND include OPEN card second
    const mixedOut = await evaluate_trip_state(
      trip,
      { lat: 25.582, lng: 91.897 },
      new Date('2026-12-26T07:00:00Z'), // 12:30 IST
      {
        routingTableFn: makeOsrmOkTable(10, 1.5),
        roadRouteFn: makeRoadOk(),
        nearbySearchFn: async () => ({
          cards: [
            { id: 'unk', name: 'Mystery Stall', openStatus: 'UNKNOWN', openStatusText: 'Call to confirm', travelTimeMinutes: 2 },
            { id: 'opn', name: 'Verified Open Diner', openStatus: 'OPEN', openStatusText: 'Open now', travelTimeMinutes: 12 },
          ],
        }),
      }
    );
    assert.strictEqual(mixedOut.state, 'FREE_TIME');
    assert.strictEqual(mixedOut.suggestions[0].name, 'Verified Open Diner');
    assert.strictEqual(mixedOut.suggestions[1].name, 'Mystery Stall');
    assert.ok(!/open verified places/i.test(mixedOut.message), 'Mixed UNKNOWN/OPEN copy must not describe all results as open');

    // Only UNKNOWN places returned -> never claim any place is open
    const unknownOnlyOut = await evaluate_trip_state(
      trip,
      { lat: 25.582, lng: 91.897 },
      new Date('2026-12-26T07:00:00Z'),
      {
        routingTableFn: makeOsrmOkTable(10, 1.5),
        roadRouteFn: makeRoadOk(),
        nearbySearchFn: async () => ({
          cards: [{ id: 'unk', name: 'Unconfirmed Stall', openStatus: 'UNKNOWN', openStatusText: 'Call to confirm', travelTimeMinutes: 3 }],
        }),
      }
    );
    assert.strictEqual(unknownOnlyOut.state, 'FREE_TIME');
    assert.ok(!/\bopen\b/i.test(unknownOnlyOut.message), `Must not claim unknown-hours places are open: ${unknownOnlyOut.message}`);
  });

  // DB integration tests (NO simulator shortcuts): executeNearbySearch OPEN-before-UNKNOWN & visit-checkin Yes/Skipped/Still going
  const suffix = crypto.randomUUID().slice(0, 8);
  let stateRow = null;
  let destRow = null;
  let user = null;
  let s1 = null;
  let s2 = null;
  let pOpen = null;
  let pUnknown = null;
  let trip = null;

  try {
    stateRow = await prisma.state.create({ data: { name: `PAState_${suffix}`, code: `PA${suffix.slice(0, 4)}`.toUpperCase() } });
    destRow = await prisma.destination.create({ data: { name: `PACity_${suffix}`, slug: `pa-city-${suffix}`, stateId: stateRow.id } });
    user = await prisma.user.create({
      data: { fullName: 'Part A Tester', email: `parta_${suffix}@example.com`, passwordHash: 'h', plan: 'PRO', locationConsentGranted: true },
    });
    s1 = await prisma.travelSpot.create({
      data: {
        name: `PA Early Spot ${suffix}`,
        slug: `pa-s1-${suffix}`,
        type: 'temple',
        latitude: 25.5788,
        longitude: 91.8933,
        openingTime: '08:00',
        closingTime: '18:00',
        destinationId: destRow.id,
      },
    });
    s2 = await prisma.travelSpot.create({
      data: {
        name: `PA Afternoon Spot ${suffix}`,
        slug: `pa-s2-${suffix}`,
        type: 'park',
        latitude: 25.5890,
        longitude: 91.9020,
        openingTime: '09:00',
        closingTime: '20:00',
        destinationId: destRow.id,
      },
    });

    // Real DB Place ranking: Sponsored closer UNKNOWN hours MUST rank AFTER verified OPEN hours!
    pUnknown = await prisma.place.create({
      data: {
        name: `PA Unconfirmed Tea ${suffix}`,
        category: 'food',
        destinationId: destRow.id,
        latitude: 25.5821,
        longitude: 91.8971, // ~15m away
        priceForOne: 60,
        verifiedAt: new Date(),
        isActive: true,
      },
    });
    pOpen = await prisma.place.create({
      data: {
        name: `PA Confirmed Open Cafe ${suffix}`,
        category: 'food',
        destinationId: destRow.id,
        latitude: 25.5850,
        longitude: 91.8990, // farther away
        open24Hours: true,
        priceForOne: 250,
        verifiedAt: new Date(),
        isActive: true,
      },
    });

    await test('DB executeNearbySearch always ranks verified OPEN places ahead of UNKNOWN-hours places', async () => {
      const nb = await executeNearbySearch({
        category: 'food',
        anchor: 'current_location',
        open_now: true,
        userId: user.id,
        incomingLocation: { lat: 25.5820, lng: 91.8970, accuracy: 12, timestamp: new Date().toISOString() },
        routingTableFn: makeOsrmOkTable(5, 1.0),
        skipQuotaCheck: true,
      });
      assert.strictEqual(nb.ok, true);
      const openIdx = nb.cards.findIndex((c) => c.name === pOpen.name);
      const unkIdx = nb.cards.findIndex((c) => c.name === pUnknown.name);
      assert.ok(openIdx >= 0 && unkIdx >= 0, 'Expected both test places in nearby results');
      assert.ok(openIdx < unkIdx, 'OPEN place must rank strictly ahead of UNKNOWN-hours place');
      assert.strictEqual(nb.cards[unkIdx].openStatus, 'UNKNOWN');
      assert.strictEqual(nb.cards[unkIdx].openStatusText, 'Call to confirm');
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    trip = await prisma.trip.create({
      data: {
        title: `Part A Live Trip ${suffix}`,
        startDate: today,
        endDate: new Date(today.getTime() + 86400000),
        status: 'ONGOING',
        userId: user.id,
        destinationId: destRow.id,
        stateId: stateRow.id,
        itineraryDays: {
          create: {
            dayNumber: 1,
            date: new Date(`${today.toISOString().slice(0, 10)}T00:00:00.000Z`),
            destinationId: destRow.id,
            newSlots: {
              create: {
                slotType: 'MORNING',
                position: 0,
                blocks: {
                  create: [
                    {
                      blockType: 'SPOT',
                      spotId: s1.id,
                      title: s1.name,
                      startTime: '09:00',
                      endTime: '10:30',
                      duration: 90,
                      orderIndex: 0,
                    },
                    {
                      blockType: 'SPOT',
                      spotId: s2.id,
                      title: s2.name,
                      startTime: '14:30',
                      endTime: '16:00',
                      duration: 90,
                      orderIndex: 1,
                    },
                  ],
                },
              },
            },
          },
        },
      },
      include: { itineraryDays: { include: { newSlots: { include: { blocks: true } } } } },
    });

    const blk1 = trip.itineraryDays[0].newSlots[0].blocks.find((b) => b.spotId === s1.id);
    const evalTime = new Date(`${today.toISOString().slice(0, 10)}T07:00:00.000Z`); // 12:30 IST

    await test('visitCheckInLive: Unknown -> prompts -> Still going -> Skipped -> Yes creates SpotVisit cleanly', async () => {
      // 1. Unknown status at 12:30 -> NOT late, asks Did you visit?
      const ev1 = await evaluateLiveTripForUser({
        userId: user.id,
        tripId: trip.id,
        location: { lat: 25.5820, lng: 91.8970, accuracy: 12, timestamp: evalTime.toISOString() },
        now: evalTime,
        deps: { routingTableFn: makeOsrmOkTable(10, 1.5), roadRouteFn: makeRoadOk() },
      });
      assert.strictEqual(ev1.state, 'FREE_TIME');
      assert.strictEqual(ev1.visitCheckInPrompt?.stopTitle, s1.name);

      // 2. Answer "Still going" -> opts blk1 back into active delay guidance!
      const rStill = makeRes();
      await visitCheckInLive({ user: { userId: user.id }, body: { tripId: trip.id, blockId: blk1.id, response: 'Still going' } }, rStill);
      assert.strictEqual(rStill.statusCode, 200);
      assert.strictEqual(rStill.body.visitStatus, 'still_going');

      const evStill = await evaluateLiveTripForUser({
        userId: user.id,
        tripId: trip.id,
        location: { lat: 25.5820, lng: 91.8970, accuracy: 12, timestamp: evalTime.toISOString() },
        now: evalTime,
        deps: { routingTableFn: makeOsrmOkTable(10, 1.5), roadRouteFn: makeRoadOk() },
      });
      assert.strictEqual(evStill.state, 'RUNNING_LATE');
      assert.strictEqual(evStill.visitCheckInPrompt, null);

      // 3. Answer "Skipped" -> clears RUNNING_LATE & clears check-in prompt without creating SpotVisit
      const rSkip = makeRes();
      await visitCheckInLive({ user: { userId: user.id }, body: { tripId: trip.id, blockId: blk1.id, response: 'Skipped' } }, rSkip);
      assert.strictEqual(rSkip.statusCode, 200);
      assert.strictEqual(rSkip.body.visitStatus, 'skipped');
      const noVisit = await prisma.spotVisit.findFirst({ where: { userId: user.id, spotId: s1.id, tripId: trip.id } });
      assert.strictEqual(noVisit, null);

      const evSkip = await evaluateLiveTripForUser({
        userId: user.id,
        tripId: trip.id,
        location: { lat: 25.5820, lng: 91.8970, accuracy: 12, timestamp: evalTime.toISOString() },
        now: evalTime,
        deps: { routingTableFn: makeOsrmOkTable(10, 1.5), roadRouteFn: makeRoadOk() },
      });
      assert.strictEqual(evSkip.state, 'FREE_TIME');
      assert.strictEqual(evSkip.visitCheckInPrompt, null);

      // 4. Answer "Yes" -> creates real SpotVisit row!
      const rYes = makeRes();
      await visitCheckInLive({ user: { userId: user.id }, body: { tripId: trip.id, blockId: blk1.id, response: 'Yes' } }, rYes);
      assert.strictEqual(rYes.statusCode, 200);
      assert.strictEqual(rYes.body.visitStatus, 'visited');
      const realVisit = await prisma.spotVisit.findFirst({ where: { userId: user.id, spotId: s1.id, tripId: trip.id } });
      assert.ok(realVisit, 'Expected SpotVisit row created for Yes response');
    });
  } finally {
    if (trip) await prisma.trip.delete({ where: { id: trip.id } }).catch(() => {});
    if (user) {
      await prisma.spotVisit.deleteMany({ where: { userId: user.id } }).catch(() => {});
      await prisma.analyticsEvent.deleteMany({ where: { userId: user.id } }).catch(() => {});
      await prisma.user.delete({ where: { id: user.id } }).catch(() => {});
    }
    for (const p of [pOpen, pUnknown].filter(Boolean)) {
      await prisma.place.delete({ where: { id: p.id } }).catch(() => {});
    }
    for (const s of [s1, s2].filter(Boolean)) {
      await prisma.travelSpot.delete({ where: { id: s.id } }).catch(() => {});
    }
    if (destRow) await prisma.destination.delete({ where: { id: destRow.id } }).catch(() => {});
    if (stateRow) await prisma.state.delete({ where: { id: stateRow.id } }).catch(() => {});
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
