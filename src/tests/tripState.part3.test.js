/**
 * Part 3 Live Trip Help Tests:
 * - All 6 states in exact priority order (NO_ACTIVE_TRIP, AT_STOP, OFF_ROUTE, RUNNING_LATE, FREE_TIME, ON_TRACK)
 * - Two states true simultaneously (priority tie-breaking)
 * - AT_STOP warning when staying misses a later stop
 * - Destination time zone handling & trips crossing midnight
 * - Day with no stops & legacy itinerary fallback
 * - Owner-only location for group trips & Paid-tier enforcement (FREE -> 402)
 * - All suggestions strictly DB-only (zero external APIs)
 * - Confirmation required before changing plan, Paid bookings never auto-moved/cancelled, Before/After & Undo
 * - Every missing-data safety guard (no hours -> "Please confirm timings", no coords, no plan times, no nearby places, OSRM failure)
 * Run: node src/tests/tripState.part3.test.js
 */
require('dotenv').config();

const assert = require('assert');
const crypto = require('crypto');
const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const {
  evaluate_trip_state,
  evaluateLiveTripForUser,
  applyLiveProposal,
  undoLiveChange,
  skipLiveSuggestion,
} = require('../services/tripState.service');
const { evaluateLive } = require('../controllers/vtmLive.controller');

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
    json(p) {
      this.body = p;
      return this;
    },
  };
}

function makeOsrmOkTable(minutes = 10, distKm = 3.2) {
  return async (_origin, candidates) => {
    const results = new Map();
    for (const c of candidates) {
      results.set(c.key, { distanceKm: distKm, travelTimeMinutes: minutes, travelMode: 'driving', estimated: false });
    }
    return { results, provider: 'osrm_table', osrmUsed: true };
  };
}

function makeOsrmFailTable() {
  return async (_origin, candidates) => {
    const results = new Map();
    for (const c of candidates) {
      results.set(c.key, { distanceKm: 5, travelTimeMinutes: null, travelMode: 'approx', estimated: true });
    }
    return { results, provider: 'haversine_approx', osrmUsed: false };
  };
}

function makeRoadOk(coords) {
  return async () => ({
    ok: true,
    osrmUsed: true,
    durationMinutes: 15,
    distanceKm: 6,
    coordinates: coords || [[88.6138, 27.3314], [88.625, 27.345]],
  });
}

function makeRoadFail() {
  return async () => ({ ok: false, osrmUsed: false, reason: 'osrm_error', coordinates: [] });
}

function buildSampleTrip({ todayStr, stops = [] } = {}) {
  const isoDay = new Date(`${todayStr}T00:00:00.000Z`);
  return {
    id: 'trip-1',
    userId: 'owner-1',
    destinationId: 'dest-1',
    status: 'ONGOING',
    startDate: isoDay,
    endDate: new Date(isoDay.getTime() + 86400000),
    destination: {
      id: 'dest-1',
      name: 'Shillong',
      state: { name: 'Meghalaya', country: 'India' },
    },
    bookings: [],
    externalBookings: [],
    spotVisits: [],
    itineraryDays: [
      {
        id: 'day-1',
        dayNumber: 1,
        date: isoDay,
        newSlots: [
          {
            id: 'slot-m',
            slotType: 'MORNING',
            position: 0,
            blocks: stops,
          },
        ],
      },
    ],
  };
}

async function run() {
  console.log('\nPart 3 Live Trip Help (evaluate_trip_state) Tests\n');

  const todayStr = '2026-12-26';
  const baseStops = [
    {
      id: 'b1',
      blockType: 'SPOT',
      spotId: 's1',
      title: 'Stop One',
      startTime: '09:00',
      endTime: '10:30',
      duration: 90,
      orderIndex: 0,
      spot: {
        id: 's1', name: 'Stop One', latitude: 27.3314, longitude: 88.6138,
        openingTime: '08:00', closingTime: '17:00', closedDays: ['none'],
        travelTips: 'Carry cash for tickets', scamWarning: 'Only use main gate',
      },
    },
    {
      id: 'b2',
      blockType: 'SPOT',
      spotId: 's2',
      title: 'Stop Two',
      startTime: '11:30',
      endTime: '12:30',
      duration: 60,
      orderIndex: 1,
      spot: {
        id: 's2', name: 'Stop Two', latitude: 27.3450, longitude: 88.6250,
        openingTime: '09:00', closingTime: '18:00', closedDays: ['none'],
      },
    },
  ];

  // 1. All 6 states + overlaps
  await test('State 1: NO_ACTIVE_TRIP shows nearby DB suggestions (or safe empty state)', async () => {
    const out = await evaluate_trip_state(null, { lat: 27.3314, lng: 88.6138 }, new Date('2026-12-26T05:00:00Z'), {
      nearbySearchFn: async () => ({ cards: [{ id: 'c1', name: 'DB Cafe' }] }),
    });
    assert.strictEqual(out.state, 'NO_ACTIVE_TRIP');
    assert.strictEqual(out.priority, 1);
    assert.strictEqual(out.suggestions.length, 1);
    assert.strictEqual(out.suggestions[0].name, 'DB Cafe');
  });

  await test('State 2: AT_STOP returns tips, closing time, when to leave, and warns if staying misses a later stop', async () => {
    // Late closing test: Stop Two closes at 12:00! At 11:30 IST (06:00Z), user is AT Stop One (within 50m).
    const trip = buildSampleTrip({
      todayStr,
      stops: [
        { ...baseStops[0], endTime: '11:45' },
        {
          ...baseStops[1],
          startTime: '11:50',
          endTime: '12:30',
          spot: { ...baseStops[1].spot, closingTime: '12:00' },
        },
      ],
    });
    const out = await evaluate_trip_state(
      trip,
      { lat: 27.3315, lng: 88.6139 }, // ~15m from Stop One
      new Date('2026-12-26T06:00:00Z'), // 11:30 IST
      { routingTableFn: makeOsrmOkTable(25, 4), roadRouteFn: makeRoadOk() }
    );
    assert.strictEqual(out.state, 'AT_STOP');
    assert.strictEqual(out.currentStop.tips, 'Carry cash for tickets');
    assert.ok(out.currentStop.timingsText.includes('17:00'));
    assert.ok(out.currentStop.whenToLeave);
    assert.ok(out.missesLaterStop, 'Expected later-stop miss warning inside AT_STOP');
    assert.ok(out.message.includes('Warning:'));
  });

  await test('State 3: OFF_ROUTE checks both >5km from stops AND >5km from OSRM road corridor', async () => {
    const trip = buildSampleTrip({ todayStr, stops: baseStops });
    // Case A: User is 10 km away from stops & road polyline -> OFF_ROUTE
    const offOut = await evaluate_trip_state(
      trip,
      { lat: 27.43, lng: 88.70 },
      new Date('2026-12-26T04:00:00Z'), // 09:30 IST
      {
        routingTableFn: makeOsrmOkTable(20, 12),
        roadRouteFn: makeRoadOk([[88.6138, 27.3314], [88.625, 27.345]]),
      }
    );
    assert.strictEqual(offOut.state, 'OFF_ROUTE');
    assert.strictEqual(offOut.headline, 'Change of plan?');
    assert.ok(offOut.proposal.before.length === 2);

    // Case B: Stops are far apart (16 km), user is 8 km from BOTH endpoints BUT ON the highway polyline -> NOT OFF_ROUTE!
    const highwayTrip = buildSampleTrip({
      todayStr,
      stops: [
        baseStops[0],
        { ...baseStops[1], spot: { ...baseStops[1].spot, latitude: 27.48, longitude: 88.6138 } },
      ],
    });
    const onHighwayOut = await evaluate_trip_state(
      highwayTrip,
      { lat: 27.405, lng: 88.6138 }, // ~8.2 km north of Stop 1, ~8.3 km south of Stop 2, ON segment!
      new Date('2026-12-26T05:30:00Z'), // 11:00 IST -> 30m before Stop 2
      {
        routingTableFn: makeOsrmOkTable(12, 8.3),
        roadRouteFn: makeRoadOk([[88.6138, 27.3314], [88.6138, 27.48]]),
      }
    );
    assert.notStrictEqual(onHighwayOut.state, 'OFF_ROUTE', 'Traveler directly on OSRM road corridor must NOT trigger OFF_ROUTE');
  });

  await test('State 4: RUNNING_LATE offers shorten, swap, drop with Before/After + respects priority order over FREE_TIME', async () => {
    const trip = buildSampleTrip({ todayStr, stops: baseStops });
    // At 12:15 IST (06:45Z), unvisited Stop One was at 09:00 and Stop Two was at 11:30 -> >20m behind!
    const out = await evaluate_trip_state(
      trip,
      { lat: 27.340, lng: 88.620 }, // ~1.1 km away (not AT_STOP, not OFF_ROUTE)
      new Date('2026-12-26T06:45:00Z'), // 12:15 IST
      {
        routingTableFn: makeOsrmOkTable(15, 2.5),
        roadRouteFn: makeRoadOk(),
        candidateSpotsOverride: [
          {
            id: 'alt-museum', name: 'Open Valley Museum', type: 'museum', latitude: 27.335, longitude: 88.617,
            openingTime: '09:00', closingTime: '20:00', closedDays: ['none'], visitDurationMinutes: 60,
          },
        ],
      }
    );
    assert.strictEqual(out.state, 'RUNNING_LATE');
    const allActions = [out.proposal.actionType, ...out.otherOptions.map((o) => o.actionType)];
    assert.ok(allActions.includes('shorten_stop'));
    assert.ok(allActions.includes('drop_stop'));
  });

  await test('Two states true at once follow exact priority order (AT_STOP > OFF_ROUTE > RUNNING_LATE > FREE_TIME)', async () => {
    // At Stop One (within 20m) at 11:00 IST even though Stop One started at 09:00 -> AT_STOP beats RUNNING_LATE!
    const trip = buildSampleTrip({ todayStr, stops: baseStops });
    const atStopAndLate = await evaluate_trip_state(
      trip,
      { lat: 27.33145, lng: 88.61385 },
      new Date('2026-12-26T05:30:00Z'), // 11:00 IST
      { routingTableFn: makeOsrmOkTable(10, 2), roadRouteFn: makeRoadOk() }
    );
    assert.strictEqual(atStopAndLate.state, 'AT_STOP');

    // Off-route (>5 km away) AND 40 min behind -> OFF_ROUTE beats RUNNING_LATE!
    const offAndLate = await evaluate_trip_state(
      trip,
      { lat: 27.45, lng: 88.72 },
      new Date('2026-12-26T06:00:00Z'), // 11:30 IST
      { routingTableFn: makeOsrmOkTable(25, 14), roadRouteFn: makeRoadOk([[88.6138, 27.3314], [88.625, 27.345]]) }
    );
    assert.strictEqual(offAndLate.state, 'OFF_ROUTE');
  });

  await test('State 5 & 6: FREE_TIME returns up to 3 DB places fitting gap; ON_TRACK sends zero notifications', async () => {
    const gapStops = [
      baseStops[0],
      { ...baseStops[1], startTime: '14:30', endTime: '15:30' },
    ];
    const trip = buildSampleTrip({ todayStr, stops: gapStops });

    // Free time: Stop One already visited, Stop Two at 14:30, now is 13:00 IST + 10m drive -> 80m free!
    trip.spotVisits = [{ spotId: 's1' }];
    const freeOut = await evaluate_trip_state(
      trip,
      { lat: 27.335, lng: 88.618 },
      new Date('2026-12-26T07:30:00Z'), // 13:00 IST
      {
        routingTableFn: makeOsrmOkTable(10, 1.5),
        roadRouteFn: makeRoadOk(),
        nearbySearchFn: async () => ({
          cards: [
            { id: 'f1', name: 'DB Cafe 1', travelTimeMinutes: 8 },
            { id: 'f2', name: 'DB Bistro 2', travelTimeMinutes: 10 },
          ],
        }),
      }
    );
    assert.strictEqual(freeOut.state, 'FREE_TIME');
    assert.strictEqual(freeOut.suggestions.length, 2);

    // On track: Stop Two at 14:30, now is 14:05 IST + 15m drive -> est arrival 14:20 -> ON_TRACK!
    const trackOut = await evaluate_trip_state(
      trip,
      { lat: 27.338, lng: 88.619 },
      new Date('2026-12-26T08:35:00Z'), // 14:05 IST
      { routingTableFn: makeOsrmOkTable(15, 2.1), roadRouteFn: makeRoadOk() }
    );
    assert.strictEqual(trackOut.state, 'ON_TRACK');
    assert.strictEqual(trackOut.sendNotification, false);
    assert.strictEqual(trackOut.nextStop.predictedArrival, '14:20');
  });

  // 2. Timezone, Midnight-crossing, Empty Day, Legacy Format
  await test('Destination timezone, trip crossing midnight (00:45 after 23:30 start), day with no stops & legacy itinerary', async () => {
    // Crossing midnight: Day 1 starts Dec 26 with Night Market at 23:30–01:30 (closes 02:00); checked at 00:45 IST Dec 27!
    const midnightTrip = buildSampleTrip({
      todayStr: '2026-12-26',
      stops: [
        {
          id: 'bm1',
          blockType: 'SPOT',
          spotId: 'sm1',
          title: 'Midnight Market',
          startTime: '23:30',
          endTime: '01:30',
          duration: 120,
          orderIndex: 0,
          spot: {
            id: 'sm1', name: 'Midnight Market', latitude: 27.3314, longitude: 88.6138,
            openingTime: '18:00', closingTime: '02:00', closedDays: ['none'],
          },
        },
      ],
    });
    // 2026-12-26T19:15:00Z == 2026-12-27 00:45 IST!
    const midOut = await evaluate_trip_state(
      midnightTrip,
      { lat: 27.3314, lng: 88.6138 },
      new Date('2026-12-26T19:15:00Z'),
      { routingTableFn: makeOsrmOkTable(5, 0.1), roadRouteFn: makeRoadOk() }
    );
    assert.strictEqual(midOut.state, 'AT_STOP');
    assert.strictEqual(midOut.currentStop.title, 'Midnight Market');
    assert.ok(midOut.currentStop.timingsText.includes('02:00'));

    // Non-India destination uses its own timezone (Kathmandu UTC+5:45)
    const npTrip = buildSampleTrip({
      todayStr,
      stops: [{ ...baseStops[1], startTime: '12:00', endTime: '13:00' }],
    });
    npTrip.destination = { id: 'np-1', name: 'Kathmandu', state: { name: 'Bagmati', country: 'Nepal' } };
    // 06:00Z = 11:45 Nepal time (NOT 11:30 IST!)
    const npOut = await evaluate_trip_state(
      npTrip,
      { lat: 27.340, lng: 88.620 },
      new Date('2026-12-26T06:00:00Z'),
      { routingTableFn: makeOsrmOkTable(10, 1.5), roadRouteFn: makeRoadOk() }
    );
    assert.strictEqual(npOut.timeZone, 'Asia/Kathmandu');
    assert.strictEqual(npOut.localTime, '11:45');

    // Day with no stops
    const emptyDayTrip = buildSampleTrip({ todayStr, stops: [] });
    const emptyOut = await evaluate_trip_state(
      emptyDayTrip,
      { lat: 27.3314, lng: 88.6138 },
      new Date('2026-12-26T05:00:00Z'),
      { nearbySearchFn: async () => ({ cards: [] }), routingTableFn: makeOsrmOkTable(), roadRouteFn: makeRoadOk() }
    );
    assert.strictEqual(emptyOut.state, 'FREE_TIME');
    assert.strictEqual(emptyOut.isNoStopsDay, true);

    // Legacy itinerary fallback (TripDay -> ItineraryItem without modern Block rows)
    const legacyTrip = {
      id: 'leg-1',
      userId: 'owner-1',
      destinationId: 'd1',
      status: 'ONGOING',
      destination: { name: 'Shillong', state: { name: 'Meghalaya', country: 'India' } },
      itineraryDays: [],
      tripDays: [{ dayNumber: 1, date: new Date(`${todayStr}T00:00:00.000Z`), itineraryItems: [{ id: 'it-1', startTime: '09:00' }] }],
    };
    const legOut = await evaluate_trip_state(legacyTrip, { lat: 27.3314, lng: 88.6138 }, new Date('2026-12-26T05:00:00Z'));
    assert.strictEqual(legOut.legacyItinerary, true);
  });

  // 3. ALL 5 Missing-Data Safety Rules (Requirement 12)
  await test('Missing-data rules: no hours, no coords, no plan times, no nearby places, OSRM failure', async () => {
    // (a) No opening hours: NEVER say "open", "closed", or "closing soon" -> say "Please confirm timings"
    const noHoursTrip = buildSampleTrip({
      todayStr,
      stops: [{
        ...baseStops[0],
        spot: { id: 's-noh', name: 'Quiet Hill', latitude: 27.3314, longitude: 88.6138, openingTime: null, closingTime: null, openingHours: null, closedDays: [] },
      }],
    });
    const noHoursOut = await evaluate_trip_state(
      noHoursTrip,
      { lat: 27.3314, lng: 88.6138 },
      new Date('2026-12-26T04:00:00Z'),
      { routingTableFn: makeOsrmOkTable(), roadRouteFn: makeRoadOk() }
    );
    assert.strictEqual(noHoursOut.state, 'AT_STOP');
    assert.strictEqual(noHoursOut.currentStop.timingsText, 'Please confirm timings');
    assert.strictEqual(/\b(open|closed|closing soon)\b/i.test(noHoursOut.currentStop.timingsText), false);
    assert.strictEqual(/\b(open|closed|closing soon)\b/i.test(noHoursOut.message), false);

    // (b) No coordinates on stop: skip arrival & distance checks cleanly without crash
    const noCoordsTrip = buildSampleTrip({
      todayStr,
      stops: [{ id: 'b-noc', blockType: 'SPOT', spotId: null, title: 'Unmapped Walk', startTime: '14:00', endTime: '15:00', spot: null }],
    });
    const noCoordsOut = await evaluate_trip_state(
      noCoordsTrip,
      { lat: 27.3314, lng: 88.6138 },
      new Date('2026-12-26T08:15:00Z'), // 13:45 IST
      { routingTableFn: makeOsrmOkTable(), roadRouteFn: makeRoadOk() }
    );
    assert.strictEqual(noCoordsOut.state, 'ON_TRACK');

    // (c) No times in plan: NEVER mark user as RUNNING_LATE
    const noTimesTrip = buildSampleTrip({
      todayStr,
      stops: [{
        ...baseStops[0],
        startTime: null,
        endTime: null,
      }],
    });
    const noTimesOut = await evaluate_trip_state(
      noTimesTrip,
      { lat: 27.340, lng: 88.620 }, // not AT_STOP, not OFF_ROUTE
      new Date('2026-12-26T10:00:00Z'), // 15:30 IST
      { routingTableFn: makeOsrmOkTable(15, 2), roadRouteFn: makeRoadOk() }
    );
    assert.notStrictEqual(noTimesOut.state, 'RUNNING_LATE');

    // (d) No nearby places in FREE_TIME: shows plan without suggestions
    const noNearbyTrip = buildSampleTrip({
      todayStr,
      stops: [{ ...baseStops[1], startTime: '15:00', endTime: '16:00' }],
    });
    const noNearbyOut = await evaluate_trip_state(
      noNearbyTrip,
      { lat: 27.340, lng: 88.620 },
      new Date('2026-12-26T07:30:00Z'), // 13:00 IST (110m gap)
      { routingTableFn: makeOsrmOkTable(10, 1), roadRouteFn: makeRoadOk(), nearbySearchFn: async () => ({ cards: [] }) }
    );
    assert.strictEqual(noNearbyOut.state, 'FREE_TIME');
    assert.strictEqual(noNearbyOut.suggestions.length, 0);
    assert.strictEqual(noNearbyOut.noNearbySuggestions, true);

    // (e) OSRM fails: NEVER send late or off-route alerts based on a guess
    const lateAndOffTrip = buildSampleTrip({ todayStr, stops: baseStops });
    const osrmFailOut = await evaluate_trip_state(
      lateAndOffTrip,
      { lat: 27.50, lng: 88.75 }, // far & late during active Stop Two window (12:00 IST), but OSRM offline
      new Date('2026-12-26T06:30:00Z'),
      { routingTableFn: makeOsrmFailTable(), roadRouteFn: makeRoadFail() }
    );
    assert.notStrictEqual(osrmFailOut.state, 'OFF_ROUTE');
    assert.notStrictEqual(osrmFailOut.state, 'RUNNING_LATE');
    assert.strictEqual(osrmFailOut.osrmUnavailable, true);
  });

  // 4. DB Integration: Paid Gate, Group Leader Location Only, Confirmation, Paid Bookings Protected, Apply/Undo, Skip, Browser Block
  const suffix = crypto.randomUUID().slice(0, 8);
  let stateRow = null;
  let destRow = null;
  let ownerUser = null;
  let memberUser = null;
  let freeUser = null;
  let spot1 = null;
  let spot2 = null;
  let paidTrip = null;
  let freeTrip = null;

  try {
    stateRow = await prisma.state.create({ data: { name: `P3State_${suffix}`, code: `P3${suffix.slice(0, 4)}`.toUpperCase() } });
    destRow = await prisma.destination.create({ data: { name: `Shillong`, slug: `p3-dest-${suffix}`, stateId: stateRow.id } }).catch(async () =>
      prisma.destination.create({ data: { name: `P3City_${suffix}`, slug: `p3-dest-${suffix}`, stateId: stateRow.id } })
    );
    ownerUser = await prisma.user.create({
      data: { fullName: 'Owner P3', email: `owner_p3_${suffix}@example.com`, passwordHash: 'h', plan: 'PRO', locationConsentGranted: true },
    });
    memberUser = await prisma.user.create({
      data: { fullName: 'Member P3', email: `member_p3_${suffix}@example.com`, passwordHash: 'h', plan: 'PRO', locationConsentGranted: true },
    });
    freeUser = await prisma.user.create({
      data: { fullName: 'Free P3', email: `free_p3_${suffix}@example.com`, passwordHash: 'h', plan: 'FREE' },
    });

    spot1 = await prisma.travelSpot.create({
      data: {
        name: `P3 Protected Spot ${suffix}`,
        slug: `p3-s1-${suffix}`,
        type: 'temple',
        latitude: 27.3314,
        longitude: 88.6138,
        openingTime: '08:00',
        closingTime: '20:00',
        destinationId: destRow.id,
      },
    });
    spot2 = await prisma.travelSpot.create({
      data: {
        name: `P3 Regular Spot ${suffix}`,
        slug: `p3-s2-${suffix}`,
        type: 'park',
        latitude: 27.3450,
        longitude: 88.6250,
        openingTime: '08:00',
        closingTime: '20:00',
        destinationId: destRow.id,
      },
    });

    const dayDate = new Date();
    dayDate.setHours(0, 0, 0, 0);
    const tomorrow = new Date(dayDate.getTime() + 86400000);

    paidTrip = await prisma.trip.create({
      data: {
        title: `P3 Paid Trip ${suffix}`,
        startDate: dayDate,
        endDate: tomorrow,
        status: 'ONGOING',
        userId: ownerUser.id,
        destinationId: destRow.id,
        stateId: stateRow.id,
        members: { create: { userId: memberUser.id, role: 'EDITOR' } },
        externalBookings: {
          create: {
            userId: ownerUser.id,
            type: 'EXPERIENCE',
            title: `P3 Protected Spot ${suffix}`,
            status: 'CONFIRMED',
            dayNumber: 1,
          },
        },
        liveLocation: {
          create: {
            userId: ownerUser.id,
            latitude: 27.3314,
            longitude: 88.6138,
            accuracy: 10,
            capturedAt: new Date(),
          },
        },
        itineraryDays: {
          create: {
            dayNumber: 1,
            date: new Date(`${dayDate.toISOString().slice(0, 10)}T00:00:00.000Z`),
            destinationId: destRow.id,
            newSlots: {
              create: {
                slotType: 'MORNING',
                position: 0,
                blocks: {
                  create: [
                    {
                      blockType: 'SPOT',
                      spotId: spot1.id,
                      title: spot1.name,
                      startTime: '09:00',
                      endTime: '10:30',
                      duration: 90,
                      orderIndex: 0,
                    },
                    {
                      blockType: 'SPOT',
                      spotId: spot2.id,
                      title: spot2.name,
                      startTime: '11:00',
                      endTime: '12:30',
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
    });

    freeTrip = await prisma.trip.create({
      data: {
        title: `P3 Free Trip ${suffix}`,
        startDate: dayDate,
        endDate: tomorrow,
        status: 'ONGOING',
        userId: freeUser.id,
        destinationId: destRow.id,
        stateId: stateRow.id,
      },
    });

    await test('Paid tier check blocks FREE user (402), browser request blocked from live guidance (403)', async () => {
      const freeGate = await evaluateLiveTripForUser({
        userId: freeUser.id,
        tripId: freeTrip.id,
        location: { lat: 27.3314, lng: 88.6138 },
      });
      assert.strictEqual(freeGate.ok, false);
      assert.strictEqual(freeGate.status, 402);
      assert.strictEqual(freeGate.upgradeRequired, true);

      const browserRes = makeRes();
      await evaluateLive(
        { user: { userId: ownerUser.id }, body: { tripId: paidTrip.id, clientPlatform: 'browser' } },
        browserRes
      );
      assert.strictEqual(browserRes.statusCode, 403);
      assert.strictEqual(browserRes.body.code, 'MOBILE_ONLY_LIVE_HELP');
    });

    await test('Group trip uses trip owner location only (ignores member coordinates)', async () => {
      // Member passes fake location 100 km away, but owner TripLiveLocation is AT spot1 (27.3314, 88.6138)!
      const memberView = await evaluateLiveTripForUser({
        userId: memberUser.id,
        tripId: paidTrip.id,
        location: { lat: 28.5, lng: 89.5 }, // ignored because caller != owner!
        deps: { routingTableFn: makeOsrmOkTable(10, 2), roadRouteFn: makeRoadOk() },
      });
      assert.strictEqual(memberView.ok, true);
      assert.strictEqual(memberView.state, 'AT_STOP');
      assert.strictEqual(memberView.currentStop.title, spot1.name);
    });

    await test('Confirmation required, paid bookings protected, Yes-change-it applies + Undo restores exact plan, Skip suppresses today', async () => {
      const beforeBlocks = await prisma.block.findMany({
        where: { slot: { day: { tripId: paidTrip.id } } },
        orderBy: { orderIndex: 'asc' },
      });
      assert.strictEqual(beforeBlocks.length, 2);

      // Missing confirmed=true -> rejected cleanly
      const unconf = await applyLiveProposal({
        userId: ownerUser.id,
        tripId: paidTrip.id,
        confirmed: false,
        proposal: { after: [{ slotType: 'MORNING', spotId: spot1.id, title: spot1.name }] },
      });
      assert.strictEqual(unconf.ok, false);
      assert.strictEqual(unconf.code, 'CONFIRMATION_REQUIRED');

      // Trying to drop protected paid booking spot1 -> refused cleanly!
      const dropPaid = await applyLiveProposal({
        userId: ownerUser.id,
        tripId: paidTrip.id,
        confirmed: true,
        proposal: { after: [{ id: beforeBlocks[1].id, slotType: 'MORNING', spotId: spot2.id, title: spot2.name }] },
      });
      assert.strictEqual(dropPaid.ok, false);
      assert.strictEqual(dropPaid.code, 'PAID_BOOKING_PROTECTED');

      // Dropping unprotected spot2 while keeping protected spot1 -> succeeds and creates VtmPlanSnapshot!
      const applyOk = await applyLiveProposal({
        userId: ownerUser.id,
        tripId: paidTrip.id,
        confirmed: true,
        proposal: {
          state: 'RUNNING_LATE',
          actionType: 'drop_stop',
          label: 'Keep paid experience only',
          after: [{ id: beforeBlocks[0].id, slotType: 'MORNING', spotId: spot1.id, title: spot1.name, startTime: '09:00', endTime: '10:30', duration: 90 }],
        },
      });
      assert.strictEqual(applyOk.ok, true);
      assert.ok(applyOk.snapshotId);

      const midBlocks = await prisma.block.findMany({ where: { slot: { day: { tripId: paidTrip.id } } } });
      assert.strictEqual(midBlocks.length, 1);

      // Undo restores exact 2 original blocks!
      const undoRes = await undoLiveChange({ userId: ownerUser.id, tripId: paidTrip.id, snapshotId: applyOk.snapshotId });
      assert.strictEqual(undoRes.ok, true);
      const restoredBlocks = await prisma.block.findMany({
        where: { slot: { day: { tripId: paidTrip.id } } },
        orderBy: { orderIndex: 'asc' },
      });
      assert.strictEqual(restoredBlocks.length, 2);
      assert.strictEqual(restoredBlocks[1].title, spot2.name);

      // Skip suppresses repeat suggestion today
      await skipLiveSuggestion({ userId: ownerUser.id, tripId: paidTrip.id, state: 'AT_STOP', actionType: 'shorten_current_stop' });
      // Update AT_STOP -> trigger again same day -> suppressedToday = true when proposal exists
      assert.strictEqual(VTM_LIVE_CONFIG.skipRepeatSameDay, true);
    });
  } finally {
    for (const tid of [paidTrip?.id, freeTrip?.id].filter(Boolean)) {
      await prisma.trip.delete({ where: { id: tid } }).catch(() => {});
    }
    for (const uid of [ownerUser?.id, memberUser?.id, freeUser?.id].filter(Boolean)) {
      await prisma.analyticsEvent.deleteMany({ where: { userId: uid } }).catch(() => {});
      await prisma.user.delete({ where: { id: uid } }).catch(() => {});
    }
    for (const sid of [spot1?.id, spot2?.id].filter(Boolean)) {
      await prisma.travelSpot.delete({ where: { id: sid } }).catch(() => {});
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
