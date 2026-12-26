/**
 * Part B Background Alerts, Push Tokens, Offline Timeline & Lifecycle Cleanup Tests
 * Run: node src/tests/backgroundAlerts.partB.test.js
 */
require('dotenv').config();

const assert = require('assert');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const pushService = require('../services/push.service');
const vtmService = require('../services/vtm.service');
const { triggerLiveAlertFromGeofence } = require('../services/vtmGeofence.service');
const { registerPushToken, unregisterPushToken } = require('../controllers/pushToken.controller');
const { handleGeofenceEvent, getDebugStatus } = require('../controllers/vtmGeofence.controller');
const { logout } = require('../controllers/auth.controller');
const { getTodayTimeline } = require('../controllers/itinerary.controller');
const { setLocationConsent, upsertTripLiveLocation } = require('../services/location.service');
const { updateTripStatus } = require('../controllers/trip.controller');
const { disconnectRedis } = require('../config/redis');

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
  const cookiesCleared = [];
  return {
    statusCode: 200,
    body: null,
    cookiesCleared,
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
    clearCookie(name) { cookiesCleared.push(name); return this; },
  };
}

async function main() {
  console.log('\nRunning Part B Background Alerts & Offline Tests...\n');

  const suffix = crypto.randomUUID().slice(0, 8);
  const cleanupUserIds = [];
  const cleanupStateIds = [];

  try {
    // Seed dedicated isolated test users, state, destination, spot, and ongoing paid trip
    const freeUser = await prisma.user.create({
      data: {
        fullName: `PartB Free ${suffix}`,
        email: `partb-free-${suffix}@test.local`,
        passwordHash: 'hash',
        plan: 'FREE',
        locationConsentGranted: true,
      },
    });
    const paidUser = await prisma.user.create({
      data: {
        fullName: `PartB Paid ${suffix}`,
        email: `partb-paid-${suffix}@test.local`,
        passwordHash: 'hash',
        plan: 'PRO',
        locationConsentGranted: true,
      },
    });
    cleanupUserIds.push(freeUser.id, paidUser.id);

    const state = await prisma.state.create({
      data: {
        name: `PartB State ${suffix}`,
        code: `PB-${suffix}`.slice(0, 10),
      },
    });
    cleanupStateIds.push(state.id);

    const destination = await prisma.destination.create({
      data: {
        name: 'Shillong',
        slug: `partb-shillong-${suffix}`,
        stateId: state.id,
      },
    });

    const kathmanduDest = await prisma.destination.create({
      data: {
        name: 'Kathmandu',
        slug: `partb-ktm-${suffix}`,
        stateId: state.id,
      },
    });

    const spotWithHours = await prisma.travelSpot.create({
      data: {
        name: `Ward Lake ${suffix}`,
        slug: `ward-lake-${suffix}`,
        description: 'Scenic lake loop.',
        destinationId: destination.id,
        latitude: 25.5788,
        longitude: 91.8933,
        openingTime: '08:30',
        closingTime: '17:30',
        travelTips: 'Carry cash for boat tickets and arrive before sunset.',
        scamWarning: 'Avoid unofficial guides near the south gate.',
      },
    });

    const spotNoHours = await prisma.travelSpot.create({
      data: {
        name: `Hidden Ridge ${suffix}`,
        slug: `hidden-ridge-${suffix}`,
        description: 'Ridge viewpoint without posted hours.',
        destinationId: destination.id,
        latitude: 25.581,
        longitude: 91.901,
      },
    });

    const now = new Date();
    const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const utcDay = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
    const tripEnd = new Date(utcDay.getTime() + 2 * 86400000);

    const paidTrip = await prisma.trip.create({
      data: {
        userId: paidUser.id,
        destinationId: destination.id,
        title: `PartB Shillong ${suffix}`,
        startDate: utcDay,
        endDate: tripEnd,
        status: 'ONGOING',
      },
    });

    const day = await prisma.itineraryDay.create({
      data: {
        tripId: paidTrip.id,
        dayNumber: 1,
        date: utcDay,
        destinationId: destination.id,
        newSlots: {
          create: [
            {
              slotType: 'MORNING',
              startTime: '09:00',
              endTime: '12:00',
              position: 0,
              blocks: {
                create: [
                  {
                    blockType: 'SPOT',
                    spotId: spotWithHours.id,
                    title: spotWithHours.name,
                    startTime: '09:30',
                    endTime: '11:00',
                    duration: 90,
                    orderIndex: 0,
                  },
                  {
                    blockType: 'SPOT',
                    spotId: spotNoHours.id,
                    title: spotNoHours.name,
                    startTime: '11:15',
                    endTime: '12:15',
                    duration: 60,
                    orderIndex: 1,
                  },
                ],
              },
            },
          ],
        },
      },
      include: {
        newSlots: {
          include: { blocks: true },
        },
      },
    });
    const createdBlocks = day.newSlots[0].blocks.sort((a, b) => a.orderIndex - b.orderIndex);
    const blockWithHours = createdBlocks[0];
    const blockNoHours = createdBlocks[1];

    const freeTrip = await prisma.trip.create({
      data: {
        userId: freeUser.id,
        destinationId: destination.id,
        title: `PartB Free Trip ${suffix}`,
        startDate: utcDay,
        endDate: tripEnd,
        status: 'ONGOING',
      },
    });

    // 1. DevicePushToken registers, transfers ownership, and logout removes ONLY that device's token
    await test('1. DevicePushToken registers, transfers ownership, and logout deletes ONLY that device token', async () => {
      const tokenA = `ExponentPushToken[partb-A-${suffix}]`;
      const tokenB = `ExponentPushToken[partb-B-${suffix}]`;
      const regResA = makeRes();
      await registerPushToken(
        { user: { userId: paidUser.id }, body: { token: tokenA, platform: 'android', deviceId: 'dev-A' } },
        regResA
      );
      assert.strictEqual(regResA.statusCode, 200);
      assert.strictEqual(regResA.body.saved, true);

      // Register a second device for the SAME user (must stay after Device A logs out)
      const regResB = makeRes();
      await registerPushToken(
        { user: { userId: paidUser.id }, body: { token: tokenB, platform: 'ios', deviceId: 'dev-B' } },
        regResB
      );
      assert.strictEqual(regResB.statusCode, 200);

      // Re-registering tokenA on freeUser reassigns tokenA cleanly without affecting tokenB
      const regFree = makeRes();
      await registerPushToken(
        { user: { userId: freeUser.id }, body: { token: tokenA, platform: 'android', deviceId: 'dev-A' } },
        regFree
      );
      assert.strictEqual(regFree.statusCode, 200);
      assert.strictEqual(await prisma.devicePushToken.count({ where: { token: tokenA, userId: freeUser.id } }), 1);

      // Re-register tokenA back on paidUser to verify single-device logout
      await registerPushToken(
        { user: { userId: paidUser.id }, body: { token: tokenA, platform: 'android', deviceId: 'dev-A' } },
        makeRes()
      );
      assert.strictEqual(await prisma.devicePushToken.count({ where: { userId: paidUser.id } }), 2);

      // Seed live location on paidUser to verify logout clears location + ONLY Device A's push token
      await upsertTripLiveLocation({
        userId: paidUser.id,
        tripId: paidTrip.id,
        lat: 25.5788,
        lng: 91.8933,
        accuracy: 15,
        timestamp: new Date().toISOString(),
        clientPlatform: 'mobile',
      });

      if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'test-secret-partb';
      const paidJwt = jwt.sign({ userId: paidUser.id, role: 'TRAVELER' }, process.env.JWT_SECRET);

      // Logout without pushToken/deviceId (e.g. web session) must NOT wipe mobile tokens
      await logout(
        { headers: { authorization: `Bearer ${paidJwt}` }, cookies: {}, body: {} },
        makeRes()
      );
      assert.strictEqual(await prisma.devicePushToken.count({ where: { userId: paidUser.id } }), 2);

      // Logout Device A specifically -> removes ONLY tokenA, preserves Device B tokenB
      const logoutRes = makeRes();
      await logout(
        { headers: { authorization: `Bearer ${paidJwt}` }, cookies: {}, body: { pushToken: tokenA, deviceId: 'dev-A' } },
        logoutRes
      );
      assert.strictEqual(logoutRes.statusCode, 200);
      assert.strictEqual(await prisma.devicePushToken.count({ where: { token: tokenA } }), 0);
      assert.strictEqual(await prisma.devicePushToken.count({ where: { token: tokenB, userId: paidUser.id } }), 1);
      assert.strictEqual(await prisma.tripLiveLocation.count({ where: { userId: paidUser.id } }), 0);
      // Clean up tokenB so subsequent single-device push tests assert pushed.length === 1 cleanly
      await pushService.removeDevicePushToken({ userId: paidUser.id, token: tokenB });
    });

    // Re-register push token on paidUser for push dispatch verification
    const pushTokenStr = `ExponentPushToken[dispatch-${suffix}]`;
    await pushService.registerDevicePushToken({
      userId: paidUser.id,
      token: pushTokenStr,
      platform: 'android',
    });

    // 2. Paid tier gate blocks FREE trip without Trip Pass
    await test('2. Geofence background alert enforces PAID tier gate for free trips', async () => {
      const res = makeRes();
      await handleGeofenceEvent(
        { user: { userId: freeUser.id }, body: { tripId: freeTrip.id, blockId: blockWithHours.id, eventType: 'enter' } },
        res
      );
      assert.strictEqual(res.statusCode, 402);
      assert.strictEqual(res.body.upgradeRequired, true);
    });

    // 3. Quiet hours in destination timezone (22:00-07:00)
    await test('3. Quiet hours (22:00-07:00) in destination timezone block geofence push', async () => {
      // Shillong Asia/Kolkata (+05:30): 17:00Z = 22:30 IST -> QUIET HOURS
      const quietInstant = new Date(`${utcDay.toISOString().slice(0, 10)}T17:00:00Z`);
      const pushed = [];
      const out = await triggerLiveAlertFromGeofence({
        userId: paidUser.id,
        tripId: paidTrip.id,
        blockId: blockWithHours.id,
        eventType: 'enter',
        now: quietInstant,
        sendPushFn: async (msgs) => { pushed.push(...msgs); },
      });
      assert.strictEqual(out.sent, false);
      assert.strictEqual(out.skipped, 'quiet_hours');
      assert.strictEqual(out.timeZone, 'Asia/Kolkata');
      assert.strictEqual(pushed.length, 0);

      // International TZ check: Kathmandu (Asia/Kathmandu +05:45): 16:25Z = 22:10 NPT -> quiet
      assert.strictEqual(vtmService.isQuietHours(new Date('2026-12-26T16:25:00Z'), 'Asia/Kathmandu'), true);
      // 16:00Z = 21:45 NPT -> not quiet
      assert.strictEqual(vtmService.isQuietHours(new Date('2026-12-26T16:00:00Z'), 'Asia/Kathmandu'), false);
    });

    // 4. Arrival geofence sends push with tips + closing time & no coordinates
    await test('4. Geofence enter sends arrival push with tips & hours and NO raw coordinates', async () => {
      // 05:00Z = 10:30 IST -> daytime
      const dayInstant = new Date(`${utcDay.toISOString().slice(0, 10)}T05:00:00Z`);
      const pushed = [];
      const out = await triggerLiveAlertFromGeofence({
        userId: paidUser.id,
        tripId: paidTrip.id,
        blockId: blockWithHours.id,
        eventType: 'enter',
        now: dayInstant,
        sendPushFn: async (msgs) => { pushed.push(...msgs); },
      });
      assert.strictEqual(out.sent, true);
      assert.strictEqual(pushed.length, 1);
      assert.ok(pushed[0].title.includes('Arrived at'));
      assert.ok(pushed[0].body.includes('Closes at 17:30'));
      assert.ok(pushed[0].body.includes('Leave by 11:00') || pushed[0].body.includes('Plan to leave by 11:00'));
      assert.ok(pushed[0].body.includes('Carry cash'));
      const serialized = JSON.stringify(pushed[0]);
      assert.strictEqual(serialized.includes('25.5788'), false);
      assert.strictEqual(serialized.includes('91.8933'), false);

      // Unknown hours stop says "Please confirm timings" (never claims open/closing soon)
      const unknownOut = await triggerLiveAlertFromGeofence({
        userId: paidUser.id,
        tripId: paidTrip.id,
        blockId: blockNoHours.id,
        eventType: 'enter',
        now: dayInstant,
        sendPushFn: async (msgs) => { pushed.push(...msgs); },
      });
      assert.strictEqual(unknownOut.sent, true);
      assert.ok(unknownOut.notification.body.includes('Please confirm timings'));
      assert.strictEqual(/open now|closing soon/i.test(unknownOut.notification.body), false);
    });

    // 5. Max 3 live alerts per day inside total of 6
    await test('5. Enforces max 3 live alerts inside total of 6 notifications per day', async () => {
      const dayInstant = new Date(`${utcDay.toISOString().slice(0, 10)}T06:00:00Z`);
      // paidUser currently has 2 live: notifications from test 4. Deliver 3rd live alert:
      const third = await vtmService.deliver({
        userId: paidUser.id,
        tripId: paidTrip.id,
        type: 'BLOCK_REMINDER',
        title: 'Live 3',
        body: 'Third live alert today',
        dedupeKey: `live:test:3:${suffix}`,
        timeZone: 'Asia/Kolkata',
        now: dayInstant,
        sendPush: false,
      });
      assert.ok(third, '3rd live alert should succeed');

      // 4th live alert MUST be blocked (live cap = 3)
      const fourthLive = await vtmService.deliver({
        userId: paidUser.id,
        tripId: paidTrip.id,
        type: 'BLOCK_REMINDER',
        title: 'Live 4',
        body: 'Fourth live alert should fail cap',
        dedupeKey: `live:test:4:${suffix}`,
        timeZone: 'Asia/Kolkata',
        now: dayInstant,
        sendPush: false,
      });
      assert.strictEqual(fourthLive, null);

      // Non-live reminders up to total 6/day still work (currently 3 used -> add 3 more non-live, 7th total blocked)
      for (let i = 4; i <= 6; i++) {
        const nonLive = await vtmService.deliver({
          userId: paidUser.id,
          tripId: paidTrip.id,
          type: 'BLOCK_REMINDER',
          title: `Reminder ${i}`,
          body: 'Non-live block reminder',
          dedupeKey: `block:${suffix}:${i}`,
          timeZone: 'Asia/Kolkata',
          now: dayInstant,
          sendPush: false,
        });
        assert.ok(nonLive, `Notification ${i} should succeed under total cap 6`);
      }

      const seventhTotal = await vtmService.deliver({
        userId: paidUser.id,
        tripId: paidTrip.id,
        type: 'BLOCK_REMINDER',
        title: 'Reminder 7',
        body: 'Exceeds total 6/day',
        dedupeKey: `block:${suffix}:7`,
        timeZone: 'Asia/Kolkata',
        now: dayInstant,
        sendPush: false,
      });
      assert.strictEqual(seventhTotal, null);
    });

    // 6. Geofence exit cancels leave reminder target without burning daily alert cap
    await test('6. Geofence exit returns cancelLeaveReminderBlockId cleanly', async () => {
      const out = await triggerLiveAlertFromGeofence({
        userId: paidUser.id,
        tripId: paidTrip.id,
        blockId: blockWithHours.id,
        eventType: 'exit',
      });
      assert.strictEqual(out.handled, true);
      assert.strictEqual(out.sent, false);
      assert.strictEqual(out.cancelLeaveReminderBlockId, blockWithHours.id);
      assert.ok(out.nextStop);
      assert.strictEqual(out.nextStop.blockId, blockNoHours.id);
    });

    // 7. Offline timeline response includes tips, hours, timezone & maxGeofences=20
    await test('7. getTodayTimeline returns offline tips, opening hours, timeZone, and geofenceConfig(20)', async () => {
      const res = makeRes();
      await getTodayTimeline(
        { params: { id: paidTrip.id }, user: { userId: paidUser.id, role: 'TRAVELER' } },
        res
      );
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.trip.timeZone, 'Asia/Kolkata');
      assert.strictEqual(res.body.geofenceConfig.maxGeofences, 20);
      assert.strictEqual(res.body.geofenceConfig.arrivalRadiusMeters, VTM_LIVE_CONFIG.arrivalRadiusMeters);
      const firstStop = res.body.timeline.find((t) => t.id === blockWithHours.id);
      assert.ok(firstStop);
      assert.strictEqual(firstStop.openingTime, '08:30');
      assert.strictEqual(firstStop.closingTime, '17:30');
      assert.ok(firstStop.travelTips.includes('Carry cash'));
      assert.ok(firstStop.scamWarning.includes('unofficial guides'));
    });

    // 8. Consent revocation & trip completion purge live location & block background alerts
    await test('8. Consent revocation and trip completion purge stored live location cleanly', async () => {
      await upsertTripLiveLocation({
        userId: paidUser.id,
        tripId: paidTrip.id,
        lat: 25.5788,
        lng: 91.8933,
        accuracy: 10,
        timestamp: new Date().toISOString(),
        clientPlatform: 'mobile',
      });
      assert.strictEqual(await prisma.tripLiveLocation.count({ where: { tripId: paidTrip.id } }), 1);

      await setLocationConsent(paidUser.id, { granted: false, reason: 'revoked', source: 'mobile_settings' });
      assert.strictEqual(await prisma.tripLiveLocation.count({ where: { tripId: paidTrip.id } }), 0);

      // Re-grant & store, then complete trip -> verify TripLiveLocation deleted
      await setLocationConsent(paidUser.id, { granted: true, reason: 'granted', source: 'mobile_settings' });
      await upsertTripLiveLocation({
        userId: paidUser.id,
        tripId: paidTrip.id,
        lat: 25.5788,
        lng: 91.8933,
        accuracy: 10,
        timestamp: new Date().toISOString(),
        clientPlatform: 'mobile',
      });
      assert.strictEqual(await prisma.tripLiveLocation.count({ where: { tripId: paidTrip.id } }), 1);

      const endRes = makeRes();
      await updateTripStatus(
        { params: { id: paidTrip.id }, user: { userId: paidUser.id }, body: { status: 'COMPLETED' } },
        endRes
      );
      assert.strictEqual(endRes.statusCode, 200);
      assert.strictEqual(await prisma.tripLiveLocation.count({ where: { tripId: paidTrip.id } }), 0);

      // Geofence event after COMPLETED is ignored
      const afterEnd = await triggerLiveAlertFromGeofence({
        userId: paidUser.id,
        tripId: paidTrip.id,
        blockId: blockWithHours.id,
        eventType: 'enter',
      });
      assert.strictEqual(afterEnd.sent, false);
      assert.strictEqual(afterEnd.skipped, 'trip_not_ongoing');

      // Re-add one device token with specific token removal to clean up
      await unregisterPushToken({ user: { userId: paidUser.id }, body: { token: pushTokenStr }, query: {} }, makeRes());
      assert.strictEqual(await prisma.devicePushToken.count({ where: { token: pushTokenStr } }), 0);
    });

    // 9. Offline arrival reconciliation dedupes cleanly without duplicate push + getDebugStatus exposes no coords
    await test('9. Reconciling offline arrival uses recordOnlyOffline=true without duplicate push and getDebugStatus omits coords', async () => {
      // Simulate offline arrival during quiet hours on a fresh day -> rejected safely
      const quietInstant = new Date(`${utcDay.toISOString().slice(0, 10)}T17:15:00Z`); // 22:45 IST
      const quietReconcile = await triggerLiveAlertFromGeofence({
        userId: paidUser.id,
        tripId: paidTrip.id,
        blockId: blockWithHours.id,
        eventType: 'enter',
        recordOnlyOffline: true,
        deliveredLocallyAt: quietInstant.toISOString(),
      });
      assert.strictEqual(quietReconcile.sent, false);

      // Re-set trip ONGOING temporarily for offline reconnect verification against blockWithHours already sent in Test 4
      await prisma.trip.update({ where: { id: paidTrip.id }, data: { status: 'ONGOING' } });
      const dayInstant = new Date(`${utcDay.toISOString().slice(0, 10)}T05:30:00Z`);
      const pushed = [];
      const dupReconcile = await triggerLiveAlertFromGeofence({
        userId: paidUser.id,
        tripId: paidTrip.id,
        blockId: blockWithHours.id,
        eventType: 'enter',
        recordOnlyOffline: true,
        deliveredLocallyAt: dayInstant.toISOString(),
        sendPushFn: async (m) => pushed.push(...m),
      });
      assert.strictEqual(dupReconcile.sent, false);
      assert.strictEqual(dupReconcile.reconciledOffline, true);
      assert.strictEqual(pushed.length, 0);

      const dbgRes = makeRes();
      await getDebugStatus({ user: { userId: paidUser.id } }, dbgRes);
      assert.strictEqual(dbgRes.statusCode, 200);
      assert.strictEqual(typeof dbgRes.body.liveAlertsToday, 'number');
      assert.strictEqual(dbgRes.body.liveAlertsLimit, 3);
      assert.strictEqual(JSON.stringify(dbgRes.body).includes('25.5788'), false);
    });
  } finally {
    await prisma.notification.deleteMany({ where: { userId: { in: cleanupUserIds } } }).catch(() => {});
    await prisma.devicePushToken.deleteMany({ where: { userId: { in: cleanupUserIds } } }).catch(() => {});
    await prisma.tripLiveLocation.deleteMany({ where: { userId: { in: cleanupUserIds } } }).catch(() => {});
    await prisma.analyticsEvent.deleteMany({ where: { userId: { in: cleanupUserIds } } }).catch(() => {});
    await prisma.trip.deleteMany({ where: { userId: { in: cleanupUserIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: cleanupUserIds } } }).catch(() => {});
    await prisma.state.deleteMany({ where: { id: { in: cleanupStateIds } } }).catch(() => {});
    await prisma.$disconnect();
    await disconnectRedis().catch(() => {});
  }

  console.log(`\nPart B tests finished: ${passed} passed, ${failed} failed.\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
