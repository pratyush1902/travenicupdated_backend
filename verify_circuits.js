const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const http = require('http');

const PASS = '\x1b[32m✔\x1b[0m';
const FAIL = '\x1b[31m✘\x1b[0m';
const INFO = '\x1b[36mℹ\x1b[0m';

function assert(label, condition, detail = '') {
  if (condition) {
    console.log(`  ${PASS} ${label}`);
  } else {
    console.log(`  ${FAIL} ${label} ${detail ? '(' + detail + ')' : ''}`);
    process.exitCode = 1;
  }
}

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

async function main() {
  console.log('\n\x1b[1m========================================\x1b[0m');
  console.log('\x1b[1m  Travenic Circuits & AI Verification\x1b[0m');
  console.log('\x1b[1m========================================\x1b[0m\n');

  // 1. Prisma DB Check
  console.log('\x1b[1m[ 1 ] Verifying Database Models & Seeds\x1b[0m');
  try {
    const circuits = await prisma.circuit.findMany({
      include: {
        stops: {
          include: {
            destination: true
          }
        },
        seasonalInfos: true
      }
    });

    assert('Found seeded circuits in database', circuits.length >= 2, `count: ${circuits.length}`);
    
    const meghalayaCircuit = circuits.find(c => c.slug === 'east-india-highlands');
    assert('Meghalaya circuit exists', !!meghalayaCircuit);
    if (meghalayaCircuit) {
      assert('Meghalaya circuit has 2 stops', meghalayaCircuit.stops.length === 2, `stops: ${meghalayaCircuit.stops.length}`);
      assert('Meghalaya stops are in order (Shillong -> Cherrapunji)', 
        meghalayaCircuit.stops[0].destination.slug === 'shillong' && 
        meghalayaCircuit.stops[1].destination.slug === 'cherrapunji'
      );
      assert('Meghalaya has seasonal advisory records', meghalayaCircuit.seasonalInfos.length >= 2, `seasons: ${meghalayaCircuit.seasonalInfos.length}`);
    }

    const rajasthanCircuit = circuits.find(c => c.slug === 'royal-rajasthan-trail');
    assert('Rajasthan circuit exists', !!rajasthanCircuit);
    if (rajasthanCircuit) {
      assert('Rajasthan circuit has 2 stops', rajasthanCircuit.stops.length === 2, `stops: ${rajasthanCircuit.stops.length}`);
      assert('Rajasthan stops are in order (Jaipur -> Udaipur)',
        rajasthanCircuit.stops[0].destination.slug === 'jaipur' &&
        rajasthanCircuit.stops[1].destination.slug === 'udaipur'
      );
    }
  } catch (e) {
    console.error(`  ${FAIL} Database check failed:`, e);
    process.exitCode = 1;
  }

  // 2. HTTP Endpoints Check (Assuming server will run)
  console.log('\n\x1b[1m[ 2 ] Verifying Public API Endpoints (GET /api/circuits)\x1b[0m');
  try {
    const listRes = await request('GET', '/circuits');
    assert('GET /api/circuits returns 200', listRes.status === 200, `status: ${listRes.status}`);
    assert('GET /api/circuits returns array of circuits', Array.isArray(listRes.body?.data), `type: ${typeof listRes.body?.data}`);
    
    const meghalayaFilterRes = await request('GET', '/circuits?state=Meghalaya');
    assert('GET /api/circuits?state=Meghalaya returns 200', meghalayaFilterRes.status === 200);
    const mCircuits = meghalayaFilterRes.body?.data || [];
    assert('Filtered list only contains Meghalaya', mCircuits.every(c => c.destinationState === 'Meghalaya'), `count: ${mCircuits.length}`);
    
    if (mCircuits.length > 0) {
      const singleRes = await request('GET', `/circuits/${mCircuits[0].id}`);
      assert(`GET /api/circuits/${mCircuits[0].id} returns 200`, singleRes.status === 200);
      assert('Circuit details include nested stops and destinations', 
        singleRes.body?.data?.stops?.[0]?.destination !== undefined
      );
    }
  } catch (e) {
    console.log(`  ${INFO} Skipping HTTP checks as local server is not active yet (will test in next phase).`);
  }

  // 3. AI Service layer controller test
  console.log('\n\x1b[1m[ 3 ] Verifying AI Streaming and standard generation exports\x1b[0m');
  try {
    const aiService = require('./src/services/ai.service');
    assert('aiService.generateCircuitItinerary is defined', typeof aiService.generateCircuitItinerary === 'function');
    assert('aiService.generateCircuitItineraryStream is defined', typeof aiService.generateCircuitItineraryStream === 'function');
  } catch (e) {
    console.error(`  ${FAIL} AI service check failed:`, e);
    process.exitCode = 1;
  }

  console.log('\n\x1b[1m========================================\x1b[0m');
  console.log('\x1b[1m  Verification Script Finished\x1b[0m');
  console.log('\x1b[1m========================================\x1b[0m\n');
}

main().catch(console.error).finally(() => prisma.$disconnect());
