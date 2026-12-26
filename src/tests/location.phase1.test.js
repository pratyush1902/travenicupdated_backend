/**
 * Phase 1 tests: Location validation, consent lifecycle, owner-only storage,
 * accuracy confirmation (>500m), privacy cleanup on revoke/trip-end, and coordinate-free analytics.
 * Run: node src/tests/location.phase1.test.js
 */
require('dotenv').config();

const assert = require('assert');
const crypto = require('crypto');
const { Writable } = require('stream');
const { execFileSync } = require('child_process');
const path = require('path');
const winston = require('winston');
const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const logger = require('../utils/logger');
const { stripCoordinates } = require('../services/analytics.service');
const { sanitizeErrorMessage, redactCoordinateStrings } = require('../utils/redactCoordinates');
const { callGroq } = require('../services/ai.service');
const {
  validateLocationPayload,
  getConsentStatus,
  setLocationConsent,
  upsertTripLiveLocation,
  getTripLiveLocation,
  purgeExpiredTripLiveLocations,
  deleteTripLocation,
} = require('../services/location.service');
const { syncExpiredTrips } = require('../utils/tripLifecycle');
const { chat, isSimpleNextStopQuery, buildVtmGroqMessages } = require('../controllers/vtm.controller');
const { updateLiveLocation } = require('../controllers/vtmLocation.controller');
const { getTripById, updateTripStatus } = require('../controllers/trip.controller');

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
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

async function run() {
  console.log('\nPhase 1 Location Service Tests\n');

  // ─── Unit tests ──────────────────────────────────────────────────────────

  await test('config exposes single-source-of-truth defaults', () => {
    assert.strictEqual(VTM_LIVE_CONFIG.arrivalRadiusMeters, 200);
    assert.strictEqual(VTM_LIVE_CONFIG.runningLateMinutes, 20);
    assert.strictEqual(VTM_LIVE_CONFIG.freeTimeMinutes, 45);
    assert.strictEqual(VTM_LIVE_CONFIG.offRouteKm, 5);
    assert.strictEqual(VTM_LIVE_CONFIG.locationStaleMinutes, 10);
    assert.strictEqual(VTM_LIVE_CONFIG.maxAccuracyMeters, 500);
    assert.deepStrictEqual(VTM_LIVE_CONFIG.searchRadiusStepsKm, [2, 5, 15]);
    assert.strictEqual(VTM_LIVE_CONFIG.resultsPerAnswer, 3);
    assert.strictEqual(VTM_LIVE_CONFIG.unpromptedMessagesPerDay, 3);
    assert.strictEqual(VTM_LIVE_CONFIG.browserBannerHideDays, 7);
  });

  await test('validateLocationPayload accepts valid fresh coordinates', () => {
    const now = new Date('2026-12-26T08:00:00Z');
    const res = validateLocationPayload(
      { lat: 25.5788, lng: 91.8933, accuracy: 24, timestamp: '2026-12-26T07:58:00Z' },
      { now }
    );
    assert.strictEqual(res.valid, true);
    assert.strictEqual(res.isStale, false);
    assert.strictEqual(res.needsAreaConfirmation, false);
    assert.strictEqual(res.coords.lat, 25.5788);
    assert.strictEqual(res.coords.lng, 91.8933);
  });

  await test('validateLocationPayload rejects impossible coordinates and timestamps', () => {
    const now = new Date('2026-12-26T08:00:00Z');
    const cases = [
      null,
      { lat: 0, lng: 0, accuracy: 10, timestamp: now.toISOString() },
      { lat: 95, lng: 91.8, accuracy: 10, timestamp: now.toISOString() },
      { lat: -91, lng: 91.8, accuracy: 10, timestamp: now.toISOString() },
      { lat: 25.5, lng: 181, accuracy: 10, timestamp: now.toISOString() },
      { lat: 'abc', lng: 91.8, accuracy: 10, timestamp: now.toISOString() },
      { lat: 25.5, lng: 91.8, accuracy: -5, timestamp: now.toISOString() },
      { lat: 25.5, lng: 91.8, accuracy: 900000, timestamp: now.toISOString() },
      { lat: 25.5, lng: 91.8, accuracy: 10, timestamp: 'not-a-date' },
      { lat: 25.5, lng: 91.8, accuracy: 10, timestamp: '2026-12-26T08:20:00Z' },
    ];
    for (const c of cases) {
      const res = validateLocationPayload(c, { now });
      assert.strictEqual(res.valid, false, `Expected invalid for ${JSON.stringify(c)}`);
    }
  });

  await test('validateLocationPayload flags >500m accuracy and >10min stale locations', () => {
    const now = new Date('2026-12-26T08:00:00Z');
    const lowAcc = validateLocationPayload(
      { lat: 25.57, lng: 91.89, accuracy: 650, timestamp: '2026-12-26T07:59:00Z' },
      { now }
    );
    assert.strictEqual(lowAcc.valid, true);
    assert.strictEqual(lowAcc.needsAreaConfirmation, true);
    assert.strictEqual(lowAcc.isStale, false);

    const stale = validateLocationPayload(
      { lat: 25.57, lng: 91.89, accuracy: 15, timestamp: '2026-12-26T07:45:00Z' },
      { now }
    );
    assert.strictEqual(stale.valid, true);
    assert.strictEqual(stale.isStale, true);
    assert.strictEqual(stale.needsAreaConfirmation, false);
  });

  await test('stripCoordinates removes coordinate fields across nested objects and arrays', () => {
    const clean = stripCoordinates({
      source: 'mobile',
      lat: 25.57,
      lng: 91.89,
      nested: {
        latitude: 25.59,
        longitude: 91.91,
        accuracy: 10,
        mode: 'stop',
        point: { lat: 25.5, lng: 91.8 },
        label: 'Shillong',
      },
      items: [
        { name: 'Spot A', coordinates: [91.89, 25.57], coords: { lat: 25.57, lon: 91.89 } },
        [{ lng: 91.9, latitude: 25.6, tag: 'food' }],
      ],
      note: 'User was near 25.5788, 91.8933',
    });
    assert.deepStrictEqual(clean, {
      source: 'mobile',
      nested: { mode: 'stop', label: 'Shillong' },
      items: [
        { name: 'Spot A' },
        [{ tag: 'food' }],
      ],
      note: 'User was near [REDACTED_COORDS]',
    });
  });

  await test('logs and error messages strip coordinates cleanly', () => {
    const capturedLogs = [];
    const memStream = new Writable({
      write(chunk, _enc, cb) {
        capturedLogs.push(chunk.toString());
        cb();
      },
    });
    const streamTransport = new winston.transports.Stream({ stream: memStream });
    logger.add(streamTransport);
    try {
      logger.error(
        'Failed Overpass query around:2000,25.5788,91.8933 and OSRM /route/v1/driving/91.8933,25.5788;91.9012,25.5811 with lat=25.5788 lng=91.8933'
      );
      logger.info('Bad payload {"latitude":25.5941,"longitude":85.1376}');
      logger.warn('OSRM error meta:', { lat: 25.5788, lng: 91.8933, detail: 'near 25.5941, 85.1376' });
    } finally {
      logger.remove(streamTransport);
    }

    const combined = capturedLogs.join('\n');
    assert.strictEqual(combined.includes('25.5788'), false);
    assert.strictEqual(combined.includes('91.8933'), false);
    assert.strictEqual(combined.includes('25.5941'), false);
    assert.strictEqual(combined.includes('85.1376'), false);

    const safeErr = sanitizeErrorMessage(
      new Error('Request failed for https://router.project-osrm.org/table/v1/driving/85.1376,25.5941;85.1400,25.6000 at 25.5941, 85.1376')
    );
    assert.strictEqual(safeErr.includes('25.5941'), false);
    assert.strictEqual(safeErr.includes('85.1376'), false);
    assert.strictEqual(redactCoordinateStrings('normal price ₹1,200 at 10:30 AM'), 'normal price ₹1,200 at 10:30 AM');
  });

  await test('food near my next stop does not trigger next-stop shortcut in English, Hindi, or Hinglish', () => {
    const nearbyQueries = [
      'food near my next stop',
      'cafe around next stop',
      'agla stop ke paas khana',
      'next stop ke pass kuch khane ko',
      'agla stop ke aas paas restaurant',
      'agle stop ke paas dawai',
      'अगले स्टॉप के पास खाना',
      'नेक्स्ट स्टॉप के पास चाय',
      'अगला स्टॉप के आसपास होटल',
    ];
    for (const q of nearbyQueries) {
      assert.strictEqual(isSimpleNextStopQuery(q), false, `Expected false for nearby query: ${q}`);
    }

    const simpleNextStopQueries = [
      "what's next",
      'what is my next stop',
      'agla stop kya hai',
      'अगला स्टॉप क्या है',
    ];
    for (const q of simpleNextStopQueries) {
      assert.strictEqual(isSimpleNextStopQuery(q), true, `Expected true for next-stop query: ${q}`);
    }
  });

  await test('full request sent to Groq contains no raw coordinates', async () => {
    let capturedGroqPayload = null;
    const mockCtx = {
      destinationName: 'Shillong',
      destinationDescription: 'Hill station in Meghalaya',
      destinationHubInfo: 'Police Bazar is the central hub',
      dayNumber: 2,
      currentTime: '12:30',
      blocks: [
        { title: 'Ward Lake', startTime: '11:00', endTime: '12:30', type: 'SPOT', visited: false },
      ],
      nextBlock: { title: 'Police Bazar', startTime: '13:00' },
      weather: { condition: 'Clear', minTempC: 12, maxTempC: 20, advice: 'Light jacket' },
      archetype: 'EXPLORER',
      candidateSpots: [{ id: 's1', name: 'Don Bosco Museum', type: 'MUSEUM' }],
    };

    const messages = buildVtmGroqMessages({
      ctx: mockCtx,
      message: 'Best lunch near Ward Lake at 25.5788, 91.8933?',
      history: [{ sender: 'user', text: 'lat=25.5788, lng=91.8933' }],
      currentAreaLabel: 'Ward Lake',
      locationMeta: { status: 'available' },
    });

    await callGroq(messages, {
      httpPost: async (_url, body) => {
        capturedGroqPayload = body;
        return {
          data: {
            choices: [{ message: { content: JSON.stringify({ answer: 'Try Travenic spots near Ward Lake.' }) } }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          },
        };
      },
    });

    const serialized = JSON.stringify(capturedGroqPayload);
    assert.strictEqual(serialized.includes('25.5788'), false);
    assert.strictEqual(serialized.includes('91.8933'), false);
    assert.strictEqual(serialized.includes('latitude'), false);
    assert.strictEqual(serialized.includes('longitude'), false);
  });

  await test('seed-user.js and seed.js refuse to seed test@travenic.com when NODE_ENV=production', () => {
    const scripts = [
      path.resolve(__dirname, '../../prisma/seed-user.js'),
      path.resolve(__dirname, '../../prisma/seed.js'),
    ];
    for (const scriptPath of scripts) {
      let failedInProd = false;
      try {
        execFileSync(process.execPath, [scriptPath], {
          env: { ...process.env, NODE_ENV: 'production' },
          stdio: 'pipe',
        });
      } catch (err) {
        const stderr = (err.stderr || '').toString() + (err.stdout || '').toString();
        if (stderr.includes('Refusing to')) failedInProd = true;
      }
      assert.strictEqual(failedInProd, true, `Expected production guard error for ${path.basename(scriptPath)}`);
    }
  });

  // ─── Database & Controller Integration Tests ─────────────────────────────

  const suffix = crypto.randomUUID().slice(0, 8);
  let ownerUser = null;
  let memberUser = null;
  let outsiderUser = null;
  let testDest = null;
  let testState = null;
  let trip = null;

  try {
    // Find existing destination or create lightweight fixture
    testDest = await prisma.destination.findFirst({ select: { id: true, stateId: true, name: true } });
    if (!testDest) {
      testState = await prisma.state.create({
        data: { name: `TestState_${suffix}`, code: `TS${suffix.slice(0, 4)}`.toUpperCase() },
      });
      testDest = await prisma.destination.create({
        data: { name: `TestDest_${suffix}`, slug: `test-dest-${suffix}`, stateId: testState.id },
      });
    }

    ownerUser = await prisma.user.create({
      data: {
        fullName: 'Owner Test',
        email: `owner_${suffix}@example.com`,
        passwordHash: 'hash',
        plan: 'PRO',
      },
    });
    memberUser = await prisma.user.create({
      data: {
        fullName: 'Member Test',
        email: `member_${suffix}@example.com`,
        passwordHash: 'hash',
        plan: 'PRO',
      },
    });
    outsiderUser = await prisma.user.create({
      data: {
        fullName: 'Outsider Test',
        email: `outsider_${suffix}@example.com`,
        passwordHash: 'hash',
        plan: 'PRO',
      },
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today.getTime() + 86400000);

    trip = await prisma.trip.create({
      data: {
        title: `Phase1 Live Test ${suffix}`,
        startDate: today,
        endDate: tomorrow,
        status: 'ONGOING',
        userId: ownerUser.id,
        stateId: testDest.stateId,
        destinationId: testDest.id,
      },
    });
    await prisma.tripMember.create({
      data: { tripId: trip.id, userId: memberUser.id, role: 'EDITOR' },
    });

    await test('blocks storing live location before consent is granted', async () => {
      const res = await upsertTripLiveLocation({
        userId: ownerUser.id,
        tripId: trip.id,
        lat: 25.5788,
        lng: 91.8933,
        accuracy: 20,
        timestamp: new Date().toISOString(),
        clientPlatform: 'mobile',
      });
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.status, 403);
      assert.strictEqual(res.code, 'LOCATION_CONSENT_REQUIRED');
    });

    await test('grants consent with timestamp and version on User and records analytics', async () => {
      const consent = await setLocationConsent(ownerUser.id, {
        granted: true,
        reason: 'granted',
        source: 'mobile_prompt',
      });
      assert.strictEqual(consent.granted, true);
      assert.ok(consent.grantedAt);
      assert.strictEqual(consent.version, VTM_LIVE_CONFIG.locationConsentVersion);

      const events = await prisma.analyticsEvent.findMany({
        where: { userId: ownerUser.id, eventType: 'location_permission_granted' },
      });
      assert.strictEqual(events.length, 1);
      assert.strictEqual(JSON.stringify(events[0].metadata).includes('lat'), false);
    });

    await test('stores single latest TripLiveLocation for trip owner and never keeps history', async () => {
      const first = await upsertTripLiveLocation({
        userId: ownerUser.id,
        tripId: trip.id,
        lat: 25.5788,
        lng: 91.8933,
        accuracy: 25,
        timestamp: new Date().toISOString(),
        clientPlatform: 'mobile',
      });
      assert.strictEqual(first.ok, true);
      assert.strictEqual(first.stored, true);

      const second = await upsertTripLiveLocation({
        userId: ownerUser.id,
        tripId: trip.id,
        lat: 25.581,
        lng: 91.895,
        accuracy: 15,
        timestamp: new Date().toISOString(),
        clientPlatform: 'mobile',
      });
      assert.strictEqual(second.ok, true);
      assert.strictEqual(second.stored, true);

      const rows = await prisma.tripLiveLocation.findMany({ where: { tripId: trip.id } });
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(rows[0].latitude, 25.581);
    });

    await test('browser location is strictly one-time and never saved to TripLiveLocation', async () => {
      const beforeRows = await prisma.tripLiveLocation.findMany({ where: { tripId: trip.id } });
      const beforeLat = beforeRows[0]?.latitude;

      const directBrowser = await upsertTripLiveLocation({
        userId: ownerUser.id,
        tripId: trip.id,
        lat: 28.6139,
        lng: 77.209,
        accuracy: 18,
        timestamp: new Date().toISOString(),
        clientPlatform: 'browser',
      });
      assert.strictEqual(directBrowser.ok, true);
      assert.strictEqual(directBrowser.stored, false);
      assert.strictEqual(directBrowser.ephemeralOnly, true);

      const putRes = makeRes();
      await updateLiveLocation(
        {
          user: { userId: ownerUser.id },
          headers: {},
          body: {
            tripId: trip.id,
            lat: 28.6139,
            lng: 77.209,
            accuracy: 18,
            timestamp: new Date().toISOString(),
            clientPlatform: 'browser',
          },
        },
        putRes
      );
      assert.strictEqual(putRes.statusCode, 200);
      assert.strictEqual(putRes.body.stored, false);

      const chatRes = makeRes();
      await chat(
        {
          user: { userId: ownerUser.id },
          headers: {},
          body: {
            message: 'what is my next stop',
            tripId: trip.id,
            clientPlatform: 'browser',
            location: { lat: 28.6139, lng: 77.209, accuracy: 18, timestamp: new Date().toISOString() },
          },
        },
        chatRes
      );
      assert.strictEqual(chatRes.statusCode, 200);

      const afterRows = await prisma.tripLiveLocation.findMany({ where: { tripId: trip.id } });
      assert.strictEqual(afterRows.length, 1);
      assert.strictEqual(afterRows[0].latitude, beforeLat);
    });

    await test('requires confirmation and refuses storage when accuracy > 500m', async () => {
      const res = await upsertTripLiveLocation({
        userId: ownerUser.id,
        tripId: trip.id,
        lat: 25.59,
        lng: 91.9,
        accuracy: 900,
        timestamp: new Date().toISOString(),
        areaConfirmed: false,
        clientPlatform: 'mobile',
      });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.stored, false);
      assert.strictEqual(res.needsAreaConfirmation, true);

      const stored = await getTripLiveLocation(ownerUser.id, trip.id);
      assert.strictEqual(stored.lat, 25.581);
    });

    await test('never uses TripLiveLocation older than 10 minutes and purges rows older than 24 hours', async () => {
      const now = new Date();
      const elevenMinsAgo = new Date(now.getTime() - 11 * 60 * 1000);
      await prisma.tripLiveLocation.update({
        where: { tripId: trip.id },
        data: { capturedAt: elevenMinsAgo },
      });
      const staleRead = await getTripLiveLocation(ownerUser.id, trip.id, { now });
      assert.strictEqual(staleRead, null);

      const twentyFiveHoursAgo = new Date(now.getTime() - 25 * 60 * 60 * 1000);
      await prisma.tripLiveLocation.update({
        where: { tripId: trip.id },
        data: { capturedAt: twentyFiveHoursAgo },
      });
      const purgedCount = await purgeExpiredTripLiveLocations({ now });
      assert.ok(purgedCount >= 1);
      assert.strictEqual(await prisma.tripLiveLocation.count({ where: { tripId: trip.id } }), 0);

      // Restore a fresh row for downstream revoke/complete tests
      await upsertTripLiveLocation({
        userId: ownerUser.id,
        tripId: trip.id,
        lat: 25.581,
        lng: 91.895,
        accuracy: 15,
        timestamp: new Date().toISOString(),
        clientPlatform: 'mobile',
      });
    });

    await test('member location is ephemeral only and never overwrites owner TripLiveLocation', async () => {
      await setLocationConsent(memberUser.id, { granted: true, reason: 'granted', source: 'mobile_prompt' });
      const res = await upsertTripLiveLocation({
        userId: memberUser.id,
        tripId: trip.id,
        lat: 25.6,
        lng: 91.92,
        accuracy: 20,
        timestamp: new Date().toISOString(),
        clientPlatform: 'mobile',
      });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.stored, false);
      assert.strictEqual(res.memberEphemeralOnly, true);

      const memberRead = await getTripLiveLocation(memberUser.id, trip.id);
      assert.strictEqual(memberRead, null);
      const outsiderRead = await getTripLiveLocation(outsiderUser.id, trip.id);
      assert.strictEqual(outsiderRead, null);
    });

    await test('trip API response never leaks TripLiveLocation fields', async () => {
      const req = { params: { id: trip.id }, user: { userId: ownerUser.id, role: 'TRAVELER' } };
      const res = makeRes();
      await getTripById(req, res);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual('liveLocation' in res.body.trip, false);
      assert.strictEqual('latestLocationLat' in res.body.trip, false);
    });

    await test('VTM chat rejects invalid coordinates with 400 and asks confirmation on >500m accuracy', async () => {
      const badReq = {
        user: { userId: ownerUser.id },
        body: {
          message: 'Where can I eat?',
          tripId: trip.id,
          location: { lat: 200, lng: 91.8, accuracy: 20, timestamp: new Date().toISOString() },
        },
      };
      const badRes = makeRes();
      await chat(badReq, badRes);
      assert.strictEqual(badRes.statusCode, 400);
      assert.strictEqual(badRes.body.code, 'INVALID_LOCATION');

      const lowAccReq = {
        user: { userId: ownerUser.id },
        body: {
          message: 'Where can I eat?',
          tripId: trip.id,
          location: { lat: 25.5788, lng: 91.8933, accuracy: 850, timestamp: new Date().toISOString() },
        },
      };
      const lowAccRes = makeRes();
      await chat(lowAccReq, lowAccRes);
      assert.strictEqual(lowAccRes.statusCode, 200);
      assert.strictEqual(lowAccRes.body.needsAreaConfirmation, true);
      assert.strictEqual(lowAccRes.body.source, 'vtm_location_confirm');
    });

    await test('revoking location consent immediately deletes stored TripLiveLocation', async () => {
      const revoked = await setLocationConsent(ownerUser.id, {
        granted: false,
        reason: 'revoked',
        source: 'mobile_settings',
      });
      assert.strictEqual(revoked.granted, false);
      assert.strictEqual(revoked.deletedLocations, 1);

      const rows = await prisma.tripLiveLocation.findMany({ where: { tripId: trip.id } });
      assert.strictEqual(rows.length, 0);

      const status = await getConsentStatus(ownerUser.id);
      assert.strictEqual(status.granted, false);
      assert.ok(status.revokedAt);
    });

    await test('completing or expiring a trip immediately deletes stored TripLiveLocation', async () => {
      await setLocationConsent(ownerUser.id, { granted: true, reason: 'granted', source: 'mobile_prompt' });
      await upsertTripLiveLocation({
        userId: ownerUser.id,
        tripId: trip.id,
        lat: 25.5788,
        lng: 91.8933,
        accuracy: 15,
        timestamp: new Date().toISOString(),
        clientPlatform: 'mobile',
      });
      assert.strictEqual(await prisma.tripLiveLocation.count({ where: { tripId: trip.id } }), 1);

      await updateTripStatus(
        { params: { id: trip.id }, body: { status: 'COMPLETED' }, user: { userId: ownerUser.id, role: 'TRAVELER' } },
        makeRes()
      );
      assert.strictEqual(await prisma.tripLiveLocation.count({ where: { tripId: trip.id } }), 0);

      // Also verify syncExpiredTrips wipes location
      const past = new Date(Date.now() - 3 * 86400000);
      await prisma.trip.update({
        where: { id: trip.id },
        data: { status: 'ONGOING', endDate: past },
      });
      await prisma.tripLiveLocation.create({
        data: {
          tripId: trip.id,
          userId: ownerUser.id,
          latitude: 25.5788,
          longitude: 91.8933,
          accuracy: 10,
          capturedAt: new Date(),
        },
      });
      await syncExpiredTrips({ userId: ownerUser.id });
      assert.strictEqual(await prisma.tripLiveLocation.count({ where: { tripId: trip.id } }), 0);
    });
  } finally {
    if (trip) {
      await deleteTripLocation(trip.id).catch(() => {});
      await prisma.trip.delete({ where: { id: trip.id } }).catch(() => {});
    }
    for (const u of [ownerUser, memberUser, outsiderUser]) {
      if (u) {
        await prisma.analyticsEvent.deleteMany({ where: { userId: u.id } }).catch(() => {});
        await prisma.user.delete({ where: { id: u.id } }).catch(() => {});
      }
    }
    if (testState && testDest) {
      await prisma.destination.delete({ where: { id: testDest.id } }).catch(() => {});
      await prisma.state.delete({ where: { id: testState.id } }).catch(() => {});
    }
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
