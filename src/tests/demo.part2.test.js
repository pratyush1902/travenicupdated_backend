/**
 * Part 2 Tests: Demo Seed, DEMO_MODE Safety & Filtering, Cleanup Command, & Dev Simulator
 * Run: node src/tests/demo.part2.test.js
 */
require('dotenv').config();

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const { seedDemoData, deleteDemoData, DEMO_PREFIX, DEMO_USER_EMAIL } = require('../../prisma/seed-demo');
const { executeNearbySearch } = require('../services/nearbySearch.service');
const { getDestinations } = require('../controllers/travel.controller');
const { getSimulatorPresets, applySimulatedState } = require('../controllers/vtmDev.controller');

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

async function run() {
  console.log('\nPart 2 Demo Data, DEMO_MODE Safety & Simulator Tests\n');
  const origNodeEnv = process.env.NODE_ENV;
  const origDemoMode = process.env.DEMO_MODE;

  try {
    await test('server refuses to boot in production when DEMO_MODE=true', () => {
      process.env.NODE_ENV = 'production';
      process.env.DEMO_MODE = 'true';
      assert.throws(() => VTM_LIVE_CONFIG.assertSafeDemoMode(), /DEMO_MODE=true is strictly forbidden/i);

      // Verify actual server.js startup exits non-zero when NODE_ENV=production & DEMO_MODE=true
      const boot = spawnSync(process.execPath, [path.resolve(__dirname, '../server.js')], {
        env: { ...process.env, NODE_ENV: 'production', DEMO_MODE: 'true' },
        encoding: 'utf8',
        timeout: 8000,
      });
      assert.notStrictEqual(boot.status, 0, 'server.js MUST refuse to start in production with DEMO_MODE=true');
    });

    await test('seedDemoData creates demo city, spots, verified food/ATM/hospital/pharmacy/places & today trip prefixed "DEMO - " with isDemo=true', async () => {
      process.env.NODE_ENV = 'development';
      const seeded = await seedDemoData();
      assert.ok(seeded.demoDestinationId);
      assert.ok(seeded.demoTripId);
      assert.strictEqual(seeded.spotsCreated >= 4, true);
      assert.strictEqual(seeded.placesCreated >= 6, true);

      const demoUser = await prisma.user.findUnique({ where: { email: DEMO_USER_EMAIL } });
      assert.ok(demoUser);
      assert.strictEqual(demoUser.isDemo, true);
      assert.ok(demoUser.fullName.startsWith(DEMO_PREFIX));

      const demoPlaces = await prisma.place.findMany({ where: { destinationId: seeded.demoDestinationId } });
      assert.ok(demoPlaces.length >= 8);
      for (const p of demoPlaces) {
        assert.strictEqual(p.isDemo, true);
        assert.ok(p.name.startsWith(DEMO_PREFIX), `Place missing DEMO prefix: ${p.name}`);
        assert.ok(p.verifiedAt instanceof Date, `Place missing verifiedAt: ${p.name}`);
      }

      const cats = new Set(demoPlaces.map((p) => p.category));
      for (const reqCat of ['food', 'atm', 'hospital', 'pharmacy']) {
        assert.strictEqual(cats.has(reqCat), true, `Missing category ${reqCat} in demo seed`);
      }

      const demoTrip = await prisma.trip.findUnique({
        where: { id: seeded.demoTripId },
        include: {
          itineraryDays: { include: { newSlots: { include: { blocks: true } } } },
        },
      });
      assert.ok(demoTrip);
      assert.strictEqual(demoTrip.isDemo, true);
      assert.ok(demoTrip.title.startsWith(DEMO_PREFIX));
      assert.strictEqual(demoTrip.itineraryDays.length, 1);
      const blockCount = demoTrip.itineraryDays[0].newSlots.reduce((s, sl) => s + sl.blocks.length, 0);
      assert.ok(blockCount >= 3);
    });

    await test('DEMO_MODE=false hides demo destinations & places; DEMO_MODE=true shows them', async () => {
      process.env.NODE_ENV = 'development';
      const demoUser = await prisma.user.findUnique({ where: { email: DEMO_USER_EMAIL } });

      // When DEMO_MODE=false -> invisible!
      process.env.DEMO_MODE = 'false';
      const hiddenDestRes = makeRes();
      await getDestinations({ query: {} }, hiddenDestRes);
      assert.strictEqual(
        hiddenDestRes.body.destinations.some((d) => d.name.includes('Sunridge Valley')),
        false,
        'Demo destination must be hidden when DEMO_MODE=false'
      );

      const hiddenNamedSearch = await executeNearbySearch({
        category: 'hospital',
        anchor: 'named_place',
        place_name: 'DEMO - Sunridge Valley',
        userId: demoUser.id,
        skipQuotaCheck: true,
      });
      assert.strictEqual(hiddenNamedSearch.locationStatus, 'place_not_found', 'Demo destination must not resolve when DEMO_MODE=false');
      assert.strictEqual(hiddenNamedSearch.cards.length, 0);

      const hiddenGpsSearch = await executeNearbySearch({
        category: 'hospital',
        anchor: 'current_location',
        userId: demoUser.id,
        incomingLocation: { lat: 27.329, lng: 88.6115, accuracy: 15, timestamp: new Date().toISOString() },
        skipQuotaCheck: true,
      });
      assert.strictEqual((hiddenGpsSearch.cards || []).some((c) => c.name.startsWith(DEMO_PREFIX)), false, 'Demo places must be hidden by coords when DEMO_MODE=false');

      // When DEMO_MODE=true -> visible!
      process.env.DEMO_MODE = 'true';
      const visibleDestRes = makeRes();
      await getDestinations({ query: {} }, visibleDestRes);
      assert.strictEqual(
        visibleDestRes.body.destinations.some((d) => d.name === 'DEMO - Sunridge Valley'),
        true,
        'Demo destination must appear when DEMO_MODE=true'
      );

      const visibleSearch = await executeNearbySearch({
        category: 'hospital',
        anchor: 'named_place',
        place_name: 'DEMO - Sunridge Valley',
        userId: demoUser.id,
        skipQuotaCheck: true,
      });
      assert.strictEqual(visibleSearch.noResults, false);
      assert.ok(visibleSearch.cards.some((c) => c.name === 'DEMO - Valley District Hospital'));
    });

    await test('dev simulator exposes presets in development, sets fake coords/time, and returns 404 in production', async () => {
      process.env.DEMO_MODE = 'true';
      const demoUser = await prisma.user.findUnique({ where: { email: DEMO_USER_EMAIL } });
      const demoTrip = await prisma.trip.findFirst({ where: { userId: demoUser.id, isDemo: true } });

      // In production -> MUST refuse (404)
      process.env.NODE_ENV = 'production';
      const prodRes = makeRes();
      await getSimulatorPresets({ user: { userId: demoUser.id }, query: {} }, prodRes);
      assert.strictEqual(prodRes.statusCode, 404);

      const prodApply = makeRes();
      await applySimulatedState({ user: { userId: demoUser.id }, body: { preset: 'at_stop' } }, prodApply);
      assert.strictEqual(prodApply.statusCode, 404);

      // In development -> works across all presets
      process.env.NODE_ENV = 'development';
      const presetsRes = makeRes();
      await getSimulatorPresets({ user: { userId: demoUser.id }, query: { tripId: demoTrip.id } }, presetsRes);
      assert.strictEqual(presetsRes.statusCode, 200);
      for (const k of ['at_stop', 'off_route', 'running_late', 'free_time', 'on_track']) {
        assert.ok(presetsRes.body.presets[k], `Missing simulator preset: ${k}`);
        const simRes = makeRes();
        await applySimulatedState({ user: { userId: demoUser.id }, body: { tripId: demoTrip.id, preset: k } }, simRes);
        assert.strictEqual(simRes.statusCode, 200);
        assert.ok(typeof simRes.body.simulatedLocation.lat === 'number');
        assert.ok(simRes.body.simulatedNow);
      }

      // Custom coordinates & time
      const customRes = makeRes();
      await applySimulatedState(
        { user: { userId: demoUser.id }, body: { tripId: demoTrip.id, lat: 27.335, lng: 88.615, hm: '19:45' } },
        customRes
      );
      assert.strictEqual(customRes.statusCode, 200);
      assert.strictEqual(customRes.body.simulatedLocation.lat, 27.335);
    });

    await test('seedDemoData supports custom --lat/--lng office coordinates with walkable stops and rejects (0,0)', async () => {
      process.env.NODE_ENV = 'development';
      await assert.rejects(() => seedDemoData({ lat: 0, lng: 0 }), /Impossible coordinates/);
      await assert.rejects(() => seedDemoData({ lat: 28.6139 }), /Provide both --lat and --lng/);

      const officeLat = 28.6139;
      const officeLng = 77.2090;
      const seeded = await seedDemoData({ lat: officeLat, lng: officeLng });
      assert.strictEqual(seeded.anchorCoordinates.lat, officeLat);
      assert.strictEqual(seeded.anchorCoordinates.lng, officeLng);
      assert.strictEqual(seeded.anchorCoordinates.customWalkable, true);

      const customSpots = await prisma.travelSpot.findMany({ where: { destinationId: seeded.demoDestinationId } });
      assert.strictEqual(customSpots.length, 6);
      for (const sp of customSpots) {
        assert.ok(Math.abs(sp.latitude - officeLat) <= 0.01, `Spot too far from office lat: ${sp.name}`);
        assert.ok(Math.abs(sp.longitude - officeLng) <= 0.01, `Spot too far from office lng: ${sp.name}`);
      }
    });

    await test('deleteDemoData removes all demo records AND demo@travenic.com (even with push tokens) while preserving real data', async () => {
      const demoUser = await prisma.user.findUnique({ where: { email: DEMO_USER_EMAIL } });
      assert.ok(demoUser);
      await prisma.devicePushToken.create({
        data: { userId: demoUser.id, token: `ExponentPushToken[demo-clean-${Date.now()}]`, platform: 'android' },
      });
      await prisma.user.update({ where: { id: demoUser.id }, data: { isDemo: false } });

      const realSpotsBefore = await prisma.travelSpot.count({ where: { isDemo: false } });
      await deleteDemoData();
      const realSpotsAfter = await prisma.travelSpot.count({ where: { isDemo: false } });
      assert.strictEqual(realSpotsAfter, realSpotsBefore, 'Real spots must stay untouched');

      const remainingDemoCount =
        (await prisma.state.count({ where: { isDemo: true } })) +
        (await prisma.destination.count({ where: { isDemo: true } })) +
        (await prisma.place.count({ where: { isDemo: true } })) +
        (await prisma.travelSpot.count({ where: { isDemo: true } })) +
        (await prisma.exclusiveListing.count({ where: { isDemo: true } })) +
        (await prisma.trip.count({ where: { isDemo: true } })) +
        (await prisma.user.count({ where: { OR: [{ isDemo: true }, { email: DEMO_USER_EMAIL }] } }));

      assert.strictEqual(remainingDemoCount, 0, 'Every demo record including demo@travenic.com must be deleted');
    });
  } finally {
    process.env.NODE_ENV = origNodeEnv;
    process.env.DEMO_MODE = origDemoMode;
    await deleteDemoData().catch(() => {});
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
