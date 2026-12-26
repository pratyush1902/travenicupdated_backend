/**
 * Part 4 Browser Message & Feature Flag Tests:
 * - APP_PUBLISHED defaults to false and controls /vtm/app-config
 * - POST /vtm/app-notify-me records user interest cleanly without coordinates
 * - Browser banner/modal analytics tracked without coordinates
 * - Normal browser chat & nearby search remain unblocked while mobile-only live evaluation is 403 for browser
 * Run: node src/tests/browserBanner.part4.test.js
 */
require('dotenv').config();

const assert = require('assert');
const crypto = require('crypto');
const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const {
  getAppStatus,
  registerAppNotifyInterest,
  trackBrowserBannerEvent,
  evaluateLive,
} = require('../controllers/vtmLive.controller');
const { executeNearbySearch } = require('../services/nearbySearch.service');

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
  console.log('\nPart 4 Browser Banner, APP_PUBLISHED & Notify-Me Tests\n');
  const origPublished = process.env.APP_PUBLISHED;
  const suffix = crypto.randomUUID().slice(0, 8);
  let user = null;

  try {
    user = await prisma.user.create({
      data: {
        fullName: 'Browser Test User',
        email: `browser_p4_${suffix}@example.com`,
        passwordHash: 'hash',
        plan: 'FREE',
      },
    });

    await test('APP_PUBLISHED defaults to false and switches dynamically when true', async () => {
      delete process.env.APP_PUBLISHED;
      const r1 = makeRes();
      await getAppStatus({}, r1);
      assert.strictEqual(r1.statusCode, 200);
      assert.strictEqual(r1.body.appPublished, false);
      assert.strictEqual(r1.body.bannerHideDays, VTM_LIVE_CONFIG.browserBannerHideDays || 7);

      process.env.APP_PUBLISHED = 'true';
      const r2 = makeRes();
      await getAppStatus({}, r2);
      assert.strictEqual(r2.body.appPublished, true);
      assert.ok(r2.body.storeUrls.android.includes('play.google.com'));
      assert.ok(r2.body.storeUrls.ios.includes('apps.apple.com'));
    });

    await test('POST /vtm/app-notify-me saves interest idempotently without coordinates', async () => {
      const first = makeRes();
      await registerAppNotifyInterest({ user: { userId: user.id }, body: { source: 'vtm_today_banner' } }, first);
      assert.strictEqual(first.statusCode, 200);
      assert.strictEqual(first.body.saved, true);
      assert.strictEqual(first.body.alreadyRegistered, false);

      const second = makeRes();
      await registerAppNotifyInterest({ user: { userId: user.id }, body: { source: 'vtm_today_popup' } }, second);
      assert.strictEqual(second.statusCode, 200);
      assert.strictEqual(second.body.alreadyRegistered, true);

      const ev = await prisma.analyticsEvent.findFirst({
        where: { userId: user.id, eventType: 'app_coming_soon_notify_interest' },
      });
      assert.ok(ev);
      assert.strictEqual(/latitude|longitude|"lat"|"lng"/i.test(JSON.stringify(ev.metadata)), false);
    });

    await test('tracks browser banner & popup tap analytics cleanly', async () => {
      for (const evt of ['browser_banner_continue', 'browser_popup_not_now', 'browser_banner_open_app']) {
        const res = makeRes();
        await trackBrowserBannerEvent({ user: { userId: user.id }, body: { eventType: evt, surface: 'today' } }, res);
        assert.strictEqual(res.statusCode, 200);
        assert.strictEqual(res.body.tracked, true);
      }
      const bad = makeRes();
      await trackBrowserBannerEvent({ user: { userId: user.id }, body: { eventType: 'invalid_ev' } }, bad);
      assert.strictEqual(bad.statusCode, 400);
    });

    await test('browser blocks live trip automation (403) while nearby search stays enabled', async () => {
      const liveRes = makeRes();
      await evaluateLive({ user: { userId: user.id }, body: { clientPlatform: 'browser' } }, liveRes);
      assert.strictEqual(liveRes.statusCode, 403);
      assert.strictEqual(liveRes.body.code, 'MOBILE_ONLY_LIVE_HELP');

      // Browser nearby search continues working for FREE users
      const nb = await executeNearbySearch({
        category: 'hospital',
        anchor: 'current_location',
        clientPlatform: 'browser',
        userId: user.id,
        incomingLocation: { lat: 25.91, lng: 91.99, accuracy: 20, timestamp: new Date().toISOString() },
        skipQuotaCheck: true,
      });
      assert.strictEqual(nb.ok, true);
      assert.strictEqual(nb.emergencyNumber, '112');
    });
  } finally {
    process.env.APP_PUBLISHED = origPublished;
    if (user) {
      await prisma.analyticsEvent.deleteMany({ where: { userId: user.id } }).catch(() => {});
      await prisma.user.delete({ where: { id: user.id } }).catch(() => {});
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
