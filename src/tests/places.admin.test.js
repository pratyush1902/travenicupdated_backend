/**
 * Admin Verified Places, CSV Import Dry-Run, Duplicate Check, Demand Gaps,
 * Spot Audit Export, and ExclusiveListing coords/hours tests.
 * Run: node src/tests/places.admin.test.js
 */
require('dotenv').config();

const assert = require('assert');
const crypto = require('crypto');
const prisma = require('../config/database');
const {
  PLACE_CSV_HEADERS,
  SPOT_AUDIT_CSV_HEADERS,
  EMPTY_PLACE_CSV_TEMPLATE,
  parseCsvRows,
  serializeCsv,
  auditTravelSpotRecord,
  computeDestinationCenters,
} = require('../utils/placesCsv');
const { executeNearbySearch } = require('../services/nearbySearch.service');
const {
  getAdminPlaces,
  checkDuplicatePlace,
  createAdminPlace,
  updateAdminPlace,
  verifyAdminPlace,
  getPlaceCsvTemplate,
  importPlacesCsv,
  getPlaceDemandGaps,
  exportSpotsAuditCsv,
  importSpotsAuditCsv,
} = require('../controllers/adminPlaces.controller');
const {
  createExclusiveListing,
  updateExclusiveListing,
  verifyExclusiveListing,
} = require('../controllers/admin.controller');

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
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
}

async function run() {
  console.log('\nAdmin Verified Places & CSV Tools Tests\n');

  const suffix = crypto.randomUUID().slice(0, 8);
  let testState = null;
  let testDest = null;
  let testZone = null;
  let testUser = null;
  const createdExclIds = [];

  try {
    testState = await prisma.state.create({
      data: { name: `AdminTestState_${suffix}`, code: `A${suffix.slice(0, 5)}`.toUpperCase() },
    });
    testDest = await prisma.destination.create({
      data: { name: `AdminCity_${suffix}`, slug: `admin-city-${suffix}`, stateId: testState.id },
    });
    testZone = await prisma.zone.create({
      data: { name: `CenterZone_${suffix}`, destinationId: testDest.id },
    });
    testUser = await prisma.user.create({
      data: {
        fullName: 'Admin Tester',
        email: `admin_p_${suffix}@example.com`,
        passwordHash: 'hash',
        role: 'ADMIN',
      },
    });

    await test('empty CSV template endpoint returns exact header row only', async () => {
      const res = makeRes();
      getPlaceCsvTemplate({}, res);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body, EMPTY_PLACE_CSV_TEMPLATE);
      const parsed = parseCsvRows(res.body);
      assert.strictEqual(parsed.length, 1);
      assert.ok(parsed[0].includes('price_for_one'));
      assert.ok(parsed[0].includes('open_24_hours'));
    });

    await test('admin place CRUD detects duplicates, flags missing hours & >= 6-month stale verification, and verifies', async () => {
      const sevenMonthsAgo = new Date();
      sevenMonthsAgo.setMonth(sevenMonthsAgo.getMonth() - 7);

      const createRes = makeRes();
      await createAdminPlace(
        {
          body: {
            name: `Sharma Dhaba ${suffix}`,
            category: 'food',
            destinationId: testDest.id,
            zoneId: testZone.id,
            latitude: 25.612,
            longitude: 85.141,
            address: 'Station Road',
            phone: '+91-9999999999',
            priceForOne: 150,
            dietTags: ['veg'],
            verifiedAt: sevenMonthsAgo.toISOString(),
          },
        },
        createRes
      );
      assert.strictEqual(createRes.statusCode, 201);
      const createdId = createRes.body.place.id;

      // Duplicate check catches same-name / nearby match
      const dupCheckRes = makeRes();
      await checkDuplicatePlace(
        {
          body: {
            name: `Sharma Dhaba ${suffix}`,
            category: 'food',
            destinationId: testDest.id,
            latitude: 25.6121,
            longitude: 85.1411,
          },
        },
        dupCheckRes
      );
      assert.strictEqual(dupCheckRes.body.hasDuplicates, true);

      // Duplicate creation blocked with 409 unless confirmDuplicate is true
      const dupCreateRes = makeRes();
      await createAdminPlace(
        {
          body: {
            name: `Sharma Dhaba ${suffix}`,
            category: 'food',
            destinationId: testDest.id,
            latitude: 25.6121,
            longitude: 85.1411,
          },
        },
        dupCreateRes
      );
      assert.strictEqual(dupCreateRes.statusCode, 409);
      assert.strictEqual(dupCreateRes.body.code, 'DUPLICATE_PLACE');

      // Needs attention audit lists this place (both missing hours and >=6 month stale)
      const listRes = makeRes();
      await getAdminPlaces({ query: { destinationId: testDest.id, filter: 'needs_attention' } }, listRes);
      assert.strictEqual(listRes.statusCode, 200);
      const audited = listRes.body.places.find((p) => p.id === createdId);
      assert.ok(audited);
      assert.strictEqual(audited.missingHours, true);
      assert.strictEqual(audited.staleVerification, true);

      // Update weekly hours + mark verified now -> clears both flags!
      const patchRes = makeRes();
      await updateAdminPlace(
        { params: { id: createdId }, body: { openingHours: { mon: '09:00-22:00', sat: '09:00-23:00' } } },
        patchRes
      );
      assert.strictEqual(patchRes.statusCode, 200);

      const verifyRes = makeRes();
      await verifyAdminPlace({ params: { id: createdId } }, verifyRes);
      assert.strictEqual(verifyRes.statusCode, 200);

      const cleanListRes = makeRes();
      await getAdminPlaces({ query: { destinationId: testDest.id, filter: 'needs_attention' } }, cleanListRes);
      assert.strictEqual(cleanListRes.body.places.some((p) => p.id === createdId), false);
    });

    await test('CSV import dryRun validates without writing DB, then commit inserts valid rows cleanly', async () => {
      const csvInput = serializeCsv(PLACE_CSV_HEADERS, [
        {
          name: `Apollo Clinic ${suffix}`,
          category: 'hospital',
          destination: `AdminCity_${suffix}`,
          zone: `CenterZone_${suffix}`,
          latitude: 25.615,
          longitude: 85.144,
          address: 'Boring Rd',
          phone: '+91-112',
          open_24_hours: true,
          source: 'field_audit',
          verified_at: '2026-12-20',
          is_active: true,
        },
        {
          name: `Sharma Dhaba ${suffix}`,
          category: 'food',
          destination: `AdminCity_${suffix}`,
          latitude: 25.612,
          longitude: 85.141,
          address: 'Station Rd',
          open_24_hours: false,
          mon: '08:00-22:00',
          price_for_one: 200,
          diet_tags: 'veg',
          source: 'csv_import',
          verified_at: '2026-12-20',
          is_active: true,
        },
        {
          name: 'Bad Row Zero',
          category: 'atm',
          destination: `AdminCity_${suffix}`,
          latitude: 0,
          longitude: 0,
          open_24_hours: true,
        },
        {
          name: 'Bad Cat',
          category: 'invalid_cat',
          destination: `AdminCity_${suffix}`,
          latitude: 25.61,
          longitude: 85.14,
          open_24_hours: false,
        },
      ]);

      const dryRes = makeRes();
      await importPlacesCsv({ body: { csvText: csvInput, dryRun: true } }, dryRes);
      assert.strictEqual(dryRes.statusCode, 200);
      assert.strictEqual(dryRes.body.dryRun, true);
      assert.strictEqual(dryRes.body.validCount, 1);
      assert.strictEqual(dryRes.body.duplicateCount, 1);
      assert.strictEqual(dryRes.body.errorCount, 2);

      // Dry run must NOT have inserted Apollo Clinic yet
      const beforeDb = await prisma.place.findFirst({ where: { name: `Apollo Clinic ${suffix}` } });
      assert.strictEqual(beforeDb, null);

      const commitRes = makeRes();
      await importPlacesCsv({ body: { csvText: csvInput, dryRun: false, skipDuplicates: true } }, commitRes);
      assert.strictEqual(commitRes.statusCode, 200);
      assert.strictEqual(commitRes.body.insertedCount, 1);
      assert.strictEqual(commitRes.body.skippedDuplicates, 1);

      const inserted = await prisma.place.findFirst({ where: { name: `Apollo Clinic ${suffix}` } });
      assert.ok(inserted);
      assert.strictEqual(inserted.open24Hours, true);
      assert.ok(inserted.verifiedAt instanceof Date);
    });

    await test('CSV row with blank verified_at imports with verifiedAt=null, stays hidden until verified, then appears', async () => {
      const csvBlankVer = serializeCsv(PLACE_CSV_HEADERS, [
        {
          name: `Pending Pharmacy ${suffix}`,
          category: 'pharmacy',
          destination: `AdminCity_${suffix}`,
          latitude: 25.616,
          longitude: 85.146,
          open_24_hours: true,
          source: 'csv_import',
          verified_at: '',
          is_active: true,
        },
      ]);

      const impRes = makeRes();
      await importPlacesCsv({ body: { csvText: csvBlankVer, dryRun: false } }, impRes);
      assert.strictEqual(impRes.statusCode, 200);
      assert.strictEqual(impRes.body.insertedCount, 1);

      const dbRow = await prisma.place.findFirst({ where: { name: `Pending Pharmacy ${suffix}` } });
      assert.ok(dbRow);
      assert.strictEqual(dbRow.verifiedAt, null);

      const hiddenSearch = await executeNearbySearch({
        category: 'pharmacy',
        anchor: 'named_place',
        place_name: `AdminCity_${suffix}`,
        userId: testUser.id,
        skipQuotaCheck: true,
      });
      assert.strictEqual(hiddenSearch.cards.some((c) => c.name === `Pending Pharmacy ${suffix}`), false);

      const verRes = makeRes();
      await verifyAdminPlace({ params: { id: dbRow.id } }, verRes);
      assert.strictEqual(verRes.statusCode, 200);

      const visibleSearch = await executeNearbySearch({
        category: 'pharmacy',
        anchor: 'named_place',
        place_name: `AdminCity_${suffix}`,
        userId: testUser.id,
        skipQuotaCheck: true,
      });
      assert.strictEqual(visibleSearch.cards.some((c) => c.name === `Pending Pharmacy ${suffix}`), true);
    });

    await test('Nepal/non-India spots are NOT flagged suspicious when consistent with their own destination', async () => {
      const nepalState = await prisma.state.create({
        data: { name: `Gandaki_${suffix}`, code: `NP${suffix.slice(0, 4)}`.toUpperCase() },
      });
      const pokhara = await prisma.destination.create({
        data: { name: `Pokhara_${suffix}`, slug: `pokhara-${suffix}`, stateId: nepalState.id },
      });
      try {
        const centers = computeDestinationCenters([
          { destinationId: pokhara.id, latitude: 28.2096, longitude: 83.9856 },
          { destinationId: pokhara.id, latitude: 28.215, longitude: 83.991 },
        ]);
        const validNepalIssues = auditTravelSpotRecord(
          {
            destinationId: pokhara.id,
            latitude: 28.2096,
            longitude: 83.9856,
            openingTime: '06:00',
            closingTime: '20:00',
            closedDays: ['none'],
          },
          centers
        );
        assert.deepStrictEqual(validNepalIssues, []);

        const mismatchedIssues = auditTravelSpotRecord(
          {
            destinationId: pokhara.id,
            latitude: 12.9716,
            longitude: 77.5946,
            openingTime: '06:00',
            closingTime: '20:00',
            closedDays: ['none'],
          },
          centers
        );
        assert.ok(mismatchedIssues.includes('suspicious_destination_mismatch'));
      } finally {
        await prisma.destination.delete({ where: { id: pokhara.id } }).catch(() => {});
        await prisma.state.delete({ where: { id: nepalState.id } }).catch(() => {});
      }
    });

    await test('demand gaps aggregates no-result searches by category and destination with zero coordinates', async () => {
      await prisma.analyticsEvent.createMany({
        data: [
          {
            userId: testUser.id,
            eventType: 'nearby_search_no_results',
            metadata: { category: 'fuel', destinationId: testDest.id, destinationName: `AdminCity_${suffix}` },
          },
          {
            userId: testUser.id,
            eventType: 'nearby_search_no_results',
            metadata: { category: 'fuel', destinationId: testDest.id, destinationName: `AdminCity_${suffix}` },
          },
        ],
      });

      const gapRes = makeRes();
      await getPlaceDemandGaps({}, gapRes);
      assert.strictEqual(gapRes.statusCode, 200);
      const hit = gapRes.body.gaps.find((g) => g.category === 'fuel' && g.destinationId === testDest.id);
      assert.ok(hit);
      assert.strictEqual(hit.count, 2);
      assert.strictEqual(JSON.stringify(hit).includes('latitude'), false);
    });

    await test('exportSpotsAuditCsv exports spots with suspicious coords, missing hours, or empty closedDays without guessing values', async () => {
      await prisma.travelSpot.create({
        data: {
          name: `Broken Zero Spot ${suffix}`,
          slug: `broken-zero-${suffix}`,
          type: 'park',
          latitude: 0,
          longitude: 0,
          openingTime: null,
          closingTime: null,
          closedDays: [],
          destinationId: testDest.id,
        },
      });

      const issuesCheck = auditTravelSpotRecord({
        latitude: 0,
        longitude: 0,
        openingTime: null,
        closingTime: null,
        closedDays: [],
      });
      assert.ok(issuesCheck.includes('suspicious_zero_coordinates'));
      assert.ok(issuesCheck.includes('missing_opening_hours'));
      assert.ok(issuesCheck.includes('missing_closed_days'));

      const csvRes = makeRes();
      await exportSpotsAuditCsv({ query: {} }, csvRes);
      assert.strictEqual(csvRes.statusCode, 200);
      const rows = parseCsvRows(csvRes.body);
      const headers = rows[0];
      const idxName = headers.indexOf('name');
      const idxOpen = headers.indexOf('openingTime');
      const idxClosedDays = headers.indexOf('closedDays');
      const idxIssues = headers.indexOf('issues');

      const foundRow = rows.find((r) => r[idxName] === `Broken Zero Spot ${suffix}`);
      assert.ok(foundRow, 'Expected broken test spot in audit export');
      assert.strictEqual(foundRow[idxOpen], '', 'Must not guess missing openingTime');
      assert.strictEqual(foundRow[idxClosedDays], '', 'Must not guess missing closedDays');
      assert.ok(foundRow[idxIssues].includes('suspicious_zero_coordinates'));
    });

    await test('TravelSpot audit CSV import supports dryRun, before/after preview, ID match, 18:00-02:00 weekday hours, open_24_hours, and never erases blank cells', async () => {
      const brokenSpot = await prisma.travelSpot.findFirst({ where: { slug: `broken-zero-${suffix}` } });
      const preserveSpot = await prisma.travelSpot.create({
        data: {
          name: `Preserve Spot ${suffix}`,
          slug: `preserve-spot-${suffix}`,
          type: 'temple',
          latitude: 25.612,
          longitude: 85.142,
          openingTime: '08:00',
          closingTime: '20:00',
          openingHours: { fri: '10:00-14:00' },
          closedDays: ['Sunday'],
          destinationId: testDest.id,
        },
      });

      const auditImportCsv = serializeCsv(SPOT_AUDIT_CSV_HEADERS, [
        {
          id: brokenSpot.id,
          name: brokenSpot.name,
          latitude: 25.614,
          longitude: 85.145,
          open_24_hours: 'true',
          mon: '18:00-02:00',
          closedDays: 'none',
        },
        {
          id: preserveSpot.id,
          // Deliberately leave openingTime, closingTime, closedDays BLANK, update ONLY tue!
          openingTime: '',
          closingTime: '',
          closedDays: '',
          tue: '18:00-02:00',
        },
        {
          id: 'non_existent_spot_id_xyz',
          latitude: 25.6,
          longitude: 85.1,
        },
      ]);

      const dryRes = makeRes();
      await importSpotsAuditCsv({ body: { csvText: auditImportCsv, dryRun: true } }, dryRes);
      assert.strictEqual(dryRes.statusCode, 200);
      assert.strictEqual(dryRes.body.dryRun, true);
      assert.strictEqual(dryRes.body.validCount, 2);
      assert.strictEqual(dryRes.body.errorCount, 1);

      const brokenPreview = dryRes.body.rows.find((r) => r.id === brokenSpot.id);
      assert.ok(brokenPreview.changes.some((c) => c.field === 'latitude' && c.before === 0 && c.after === 25.614));
      assert.ok(brokenPreview.changes.some((c) => c.field === 'open24Hours' && c.before === false && c.after === true));

      const commitRes = makeRes();
      await importSpotsAuditCsv({ body: { csvText: auditImportCsv, dryRun: false } }, commitRes);
      assert.strictEqual(commitRes.statusCode, 200);
      assert.strictEqual(commitRes.body.updatedCount, 2);

      const updatedBroken = await prisma.travelSpot.findUnique({ where: { id: brokenSpot.id } });
      assert.strictEqual(updatedBroken.latitude, 25.614);
      assert.strictEqual(updatedBroken.open24Hours, true);
      assert.deepStrictEqual(updatedBroken.openingHours, { mon: '18:00-02:00' });

      const updatedPreserve = await prisma.travelSpot.findUnique({ where: { id: preserveSpot.id } });
      assert.strictEqual(updatedPreserve.openingTime, '08:00', 'Blank cell must NEVER erase openingTime');
      assert.strictEqual(updatedPreserve.closingTime, '20:00', 'Blank cell must NEVER erase closingTime');
      assert.deepStrictEqual(updatedPreserve.closedDays, ['Sunday'], 'Blank cell must NEVER erase closedDays');
      assert.deepStrictEqual(updatedPreserve.openingHours, { fri: '10:00-14:00', tue: '18:00-02:00' }, 'Existing weekday keys preserved');
    });

    await test('ExclusiveListing saves & updates latitude, longitude, open24Hours, weekly openingHours, and verifiedAt', async () => {
      const createRes = makeRes();
      await createExclusiveListing(
        {
          body: {
            name: `Royal Partner Lounge ${suffix}`,
            category: 'FOOD',
            destinationId: testDest.id,
            shortDescription: 'Verified cafe with coordinates',
            latitude: 25.618,
            longitude: 85.148,
            openingHours: { mon: '08:00-22:00', tue: '08:00-22:00' },
            open24Hours: false,
          },
        },
        createRes,
        (e) => { throw e; }
      );
      assert.strictEqual(createRes.statusCode, 201);
      createdExclIds.push(createRes.body.id);
      assert.strictEqual(createRes.body.latitude, 25.618);
      assert.strictEqual(createRes.body.longitude, 85.148);
      assert.strictEqual(createRes.body.verifiedAt, null);
      assert.deepStrictEqual(createRes.body.openingHours, { mon: '08:00-22:00', tue: '08:00-22:00' });

      // Traveller-facing ExclusiveListing endpoints must exclude unverified listings
      const exclHiddenCount = await prisma.exclusiveListing.count({
        where: { id: createRes.body.id, isActive: true, verifiedAt: { not: null } },
      });
      assert.strictEqual(exclHiddenCount, 0, 'Unverified ExclusiveListing must stay hidden from travellers');

      const verRes = makeRes();
      await verifyExclusiveListing({ params: { id: createRes.body.id } }, verRes);
      assert.strictEqual(verRes.statusCode, 200);
      assert.ok(verRes.body.verifiedAt);

      const exclVisibleCount = await prisma.exclusiveListing.count({
        where: { id: createRes.body.id, isActive: true, verifiedAt: { not: null } },
      });
      assert.strictEqual(exclVisibleCount, 1, 'Verified ExclusiveListing must become visible to travellers');

      const updRes = makeRes();
      await updateExclusiveListing(
        {
          params: { id: createRes.body.id },
          body: { open24Hours: true },
        },
        updRes,
        (e) => { throw e; }
      );
      assert.strictEqual(updRes.statusCode, 200);
      assert.strictEqual(updRes.body.open24Hours, true);
    });
  } finally {
    for (const exId of createdExclIds) {
      await prisma.exclusiveListing.delete({ where: { id: exId } }).catch(() => {});
    }
    if (testUser) {
      await prisma.analyticsEvent.deleteMany({ where: { userId: testUser.id } }).catch(() => {});
      await prisma.user.delete({ where: { id: testUser.id } }).catch(() => {});
    }
    if (testDest) await prisma.destination.delete({ where: { id: testDest.id } }).catch(() => {});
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
