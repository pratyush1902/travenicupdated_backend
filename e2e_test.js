/**
 * E2E API Test Suite for Travenic
 * Tests: Login, Trip Creation (single & multi), Itinerary Gen, Day Timeline, Spot Page, Rebuild, Route Preview
 */

const http = require('http');
const https = require('https');

const BASE_URL = 'http://localhost:5005/api';
let authToken = '';
let tripId = '';
let tripId2 = '';
let dayId = 1;
let spotSlug = '';

const PASS = '\x1b[32m✔\x1b[0m';
const FAIL = '\x1b[31m✘\x1b[0m';
const INFO = '\x1b[36mℹ\x1b[0m';

async function request(method, path, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const options = {
      hostname: 'localhost',
      port: 5005,
      path: '/api' + path,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      },
    };

    const req = http.request(options, (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
        catch { resolve({ status: res.statusCode, body: raw }); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function assert(label, condition, detail = '') {
  if (condition) {
    console.log(`  ${PASS} ${label}`);
  } else {
    console.log(`  ${FAIL} ${label} ${detail ? '(' + detail + ')' : ''}`);
  }
}

async function run() {
  console.log('\n\x1b[1m========================================\x1b[0m');
  console.log('\x1b[1m  Travenic E2E API Test Suite\x1b[0m');
  console.log('\x1b[1m========================================\x1b[0m\n');

  // ─── Health Check ───────────────────────────────────────────────────────────
  console.log('\x1b[1m[ 0 ] Health Check\x1b[0m');
  try {
    const res = await request('GET', '/health');
    assert('Health endpoint responds', res.status === 200, `status: ${res.status}`);
  } catch (e) { console.log(`  ${FAIL} Health failed: ${e.message}`); }

  // ─── Login ──────────────────────────────────────────────────────────────────
  console.log('\n\x1b[1m[ 1 ] Login\x1b[0m');
  try {
    const res = await request('POST', '/auth/login', { email: 'tester@travenic.com', password: 'Password@123' });
    assert('POST /auth/login returns 200', res.status === 200, `status: ${res.status}`);
    authToken = res.body?.token || res.body?.data?.token || '';
    assert('Auth token received', !!authToken, `token: ${authToken?.substring(0, 20)}...`);
  } catch (e) { console.log(`  ${FAIL} Login failed: ${e.message}`); }

  // ─── Test 1: Create Trip (Single Destination) ─────────────────────────────
  console.log('\n\x1b[1m[ Test 1 ] Create Trip (Single Destination)\x1b[0m');
  try {
    // Get states first
    const statesRes = await request('GET', '/destinations/states', null, authToken);
    assert('GET /destinations/states returns 200', statesRes.status === 200, `status: ${statesRes.status}`);
    const states = statesRes.body?.data || statesRes.body?.states || statesRes.body || [];
    const firstState = Array.isArray(states) ? states[0] : null;
    console.log(`  ${INFO} States available: ${Array.isArray(states) ? states.length : 'N/A'}`);

    if (firstState?.id) {
      const destsRes = await request('GET', `/destinations?state_id=${firstState.id}`, null, authToken);
      assert('GET /destinations returns 200', destsRes.status === 200, `status: ${destsRes.status}`);
      const dests = destsRes.body?.data || destsRes.body?.destinations || destsRes.body || [];
      const firstDest = Array.isArray(dests) ? dests[0] : null;
      console.log(`  ${INFO} Destinations for ${firstState.name}: ${Array.isArray(dests) ? dests.length : 'N/A'}`);

      if (firstDest?.id) {
        spotSlug = firstDest?.slug || '';
        const today = new Date();
        const start = today.toISOString().slice(0, 10);
        const end = new Date(today.getTime() + 2 * 86400000).toISOString().slice(0, 10);

        const tripRes = await request('POST', '/trips', {
          title: 'E2E Single Dest Test',
          destination_ids: [firstDest.id],
          start_date: start,
          end_date: end,
          traveler_count: 1,
          type: 'Leisure',
          style: 'Balanced',
        }, authToken);

        assert('POST /trips returns 200/201', [200, 201].includes(tripRes.status), `status: ${tripRes.status}`);
        tripId = tripRes.body?.trip?.id || tripRes.body?.data?.id || tripRes.body?.id || '';
        assert('Trip ID received', !!tripId, `id: ${tripId}`);
        console.log(`  ${INFO} Trip created: ${tripId}, Destination: ${firstDest.name}`);
      }
    }
  } catch (e) { console.log(`  ${FAIL} Single dest trip failed: ${e.message}`); }

  // ─── Test 2: Create Trip (Multiple Destinations) ──────────────────────────
  console.log('\n\x1b[1m[ Test 2 ] Create Trip (Multiple Destinations)\x1b[0m');
  try {
    const statesRes = await request('GET', '/destinations/states', null, authToken);
    const states = statesRes.body?.data || statesRes.body?.states || statesRes.body || [];
    const firstState = Array.isArray(states) ? states[0] : null;

    if (firstState?.id) {
      const destsRes = await request('GET', `/destinations?state_id=${firstState.id}`, null, authToken);
      const dests = destsRes.body?.data || destsRes.body?.destinations || destsRes.body || [];
      const destIds = Array.isArray(dests) ? dests.slice(0, 2).map(d => d.id) : [];

      if (destIds.length >= 2) {
        const today = new Date();
        const start = today.toISOString().slice(0, 10);
        const end = new Date(today.getTime() + 3 * 86400000).toISOString().slice(0, 10);

        const tripRes = await request('POST', '/trips', {
          title: 'E2E Multi-Dest Test',
          destination_ids: destIds,
          start_date: start,
          end_date: end,
          traveler_count: 2,
          type: 'Adventure',
          style: 'Packed',
        }, authToken);

        assert('POST /trips (multi) returns 200/201', [200, 201].includes(tripRes.status), `status: ${tripRes.status}`);
        tripId2 = tripRes.body?.trip?.id || tripRes.body?.data?.id || tripRes.body?.id || '';
        assert('Multi-Dest Trip ID received', !!tripId2, `id: ${tripId2}`);
        console.log(`  ${INFO} Multi-dest trip: ${tripId2}, Destinations: ${destIds.join(', ')}`);
      } else {
        console.log(`  ${INFO} Not enough destinations for multi-dest test, skipping`);
      }
    }
  } catch (e) { console.log(`  ${FAIL} Multi-dest trip failed: ${e.message}`); }

  // ─── Test 3: Get Itinerary (Day Timeline) ─────────────────────────────────
  console.log('\n\x1b[1m[ Test 3 ] Get Day Timeline (Itinerary)\x1b[0m');
  if (tripId) {
    try {
      const itinRes = await request('GET', `/trips/${tripId}/days/${dayId}`, null, authToken);
      assert(`GET /trips/${tripId}/days/${dayId} returns 200`, itinRes.status === 200, `status: ${itinRes.status}`);
      const slots = itinRes.body?.data?.slots || itinRes.body?.slots || [];
      assert('Day has slots (Morning/Afternoon/Evening)', Array.isArray(slots) && slots.length > 0, `slots: ${slots.length}`);
      const slotTypes = slots.map(s => s.slot_type).join(', ');
      console.log(`  ${INFO} Slot types: ${slotTypes}`);
      if (Array.isArray(slots) && slots.length > 0) {
        const firstSpot = slots[0]?.spots?.[0];
        if (firstSpot?.slug) spotSlug = firstSpot.slug;
        console.log(`  ${INFO} First spot in Day 1: ${firstSpot?.name || 'N/A'} (slug: ${firstSpot?.slug || 'N/A'})`);
      }
    } catch (e) { console.log(`  ${FAIL} Day timeline failed: ${e.message}`); }
  } else {
    console.log(`  ${INFO} Skipping - no tripId available`);
  }

  // ─── Test 5: Spot Detail Page ──────────────────────────────────────────────
  console.log('\n\x1b[1m[ Test 5 ] Spot Detail Page\x1b[0m');
  if (spotSlug) {
    try {
      const spotRes = await request('GET', `/spots/${spotSlug}`, null, authToken);
      assert(`GET /spots/${spotSlug} returns 200`, spotRes.status === 200, `status: ${spotRes.status}`);
      const spot = spotRes.body?.data || spotRes.body?.spot || spotRes.body;
      assert('Spot has name', !!spot?.name, `name: ${spot?.name}`);
      assert('Spot has coordinates', !!(spot?.latitude && spot?.longitude), `lat: ${spot?.latitude}, lng: ${spot?.longitude}`);
      console.log(`  ${INFO} Spot: ${spot?.name}, Activities: ${spot?.activities?.length ?? 'N/A'}`);
    } catch (e) { console.log(`  ${FAIL} Spot detail failed: ${e.message}`); }
  } else {
    console.log(`  ${INFO} Skipping - no spot slug available`);
  }

  // ─── Test 6: Nearby Suggestions ───────────────────────────────────────────
  console.log('\n\x1b[1m[ Test 6 ] Nearby Suggestions\x1b[0m');
  if (spotSlug) {
    try {
      const nearbyRes = await request('GET', `/spots/${spotSlug}/nearby`, null, authToken);
      assert(`GET /spots/${spotSlug}/nearby returns 200`, nearbyRes.status === 200, `status: ${nearbyRes.status}`);
      const nearby = nearbyRes.body?.data || nearbyRes.body?.spots || nearbyRes.body || [];
      assert('Nearby spots list returned', Array.isArray(nearby), `type: ${typeof nearby}`);
      console.log(`  ${INFO} Nearby spots: ${Array.isArray(nearby) ? nearby.length : nearby}`);
    } catch (e) { console.log(`  ${FAIL} Nearby suggestions failed: ${e.message}`); }
  } else {
    console.log(`  ${INFO} Skipping - no spot slug available`);
  }

  // ─── Test 7: Smart Day Rebuild ────────────────────────────────────────────
  console.log('\n\x1b[1m[ Test 7 ] Smart Day Rebuild\x1b[0m');
  if (tripId) {
    try {
      const rebuildRes = await request('POST', `/trips/${tripId}/days/${dayId}/rebuild`, {}, authToken);
      assert(`POST /trips/${tripId}/days/${dayId}/rebuild returns 200`, [200, 201, 202].includes(rebuildRes.status), `status: ${rebuildRes.status}`);
      const rebuilt = rebuildRes.body?.data?.slots || rebuildRes.body?.slots || [];
      assert('Rebuilt day has slots', Array.isArray(rebuilt) && rebuilt.length > 0, `slots: ${rebuilt.length}`);
    } catch (e) { console.log(`  ${FAIL} Rebuild failed: ${e.message}`); }
  } else {
    console.log(`  ${INFO} Skipping - no tripId available`);
  }

  // ─── Test 8: Route Preview ─────────────────────────────────────────────────
  console.log('\n\x1b[1m[ Test 8 ] Route Preview (Polyline)\x1b[0m');
  if (tripId) {
    try {
      const routeRes = await request('GET', `/trips/${tripId}/days/${dayId}`, null, authToken);
      const polyline = routeRes.body?.data?.polyline || routeRes.body?.polyline || null;
      assert('Day timeline includes route polyline', !!polyline, polyline ? `polyline: ${polyline.slice(0, 30)}...` : 'null');
    } catch (e) { console.log(`  ${FAIL} Route preview failed: ${e.message}`); }
  } else {
    console.log(`  ${INFO} Skipping - no tripId available`);
  }

  // ─── Weather API ──────────────────────────────────────────────────────────
  console.log('\n\x1b[1m[ Bonus ] Weather API\x1b[0m');
  try {
    const weatherRes = await request('GET', '/travel/weather?lat=28.6139&lng=77.2090', null, authToken);
    assert('GET /travel/weather returns 200', weatherRes.status === 200, `status: ${weatherRes.status}`);
    const w = weatherRes.body?.data || weatherRes.body;
    assert('Weather has temperature', w?.temp !== undefined, `temp: ${w?.temp}`);
    console.log(`  ${INFO} Weather: ${w?.temp}°C, ${w?.condition}`);
  } catch (e) { console.log(`  ${FAIL} Weather API failed: ${e.message}`); }

  console.log('\n\x1b[1m========================================\x1b[0m');
  console.log('\x1b[1m  E2E Test Suite Complete\x1b[0m');
  console.log('\x1b[1m========================================\x1b[0m\n');
}

run().catch(console.error);
