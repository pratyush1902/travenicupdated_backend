/**
 * Executes 10 real nearby searches each for Patna, Shillong, and Jaipur (30 total)
 * using live PostgreSQL Travenic DB + live Overpass API + live OSRM table routing.
 * Reports how many returned results, and how many had opening hours & prices.
 * Usage: node src/tests/run_city_searches.phase2.js
 */
require('dotenv').config();

const prisma = require('../config/database');
const { executeNearbySearch, parseNearbyIntentDeterministic } = require('../services/nearbySearch.service');

const CITY_QUERIES = [
  (city) => `places to eat in ${city}`,
  (city) => `best cafes in ${city}`,
  (city) => `hospital in ${city}`,
  (city) => `pharmacy in ${city}`,
  (city) => `atm in ${city}`,
  (city) => `petrol pump in ${city}`,
  (city) => `public toilet in ${city}`,
  (city) => `tourist spots in ${city}`,
  (city) => `biryani or local restaurant in ${city}`,
  (city) => `activities in ${city}`,
];

async function main() {
  const cities = ['Patna', 'Shillong', 'Jaipur'];
  const summary = [];

  for (const city of cities) {
    console.log(`\n=== ${city} (10 real searches) ===`);
    let searchesWithResults = 0;
    let totalCards = 0;
    let cardsWithHours = 0;
    let cardsWithPrices = 0;
    let osrmUsedCount = 0;
    let providerErrors = 0;

    for (let i = 0; i < CITY_QUERIES.length; i++) {
      const qText = CITY_QUERIES[i](city);
      const intent = parseNearbyIntentDeterministic(qText);
      const res = await executeNearbySearch({
        ...intent,
        anchor: 'named_place',
        place_name: city,
        userId: null, // Does not pollute any user analytics quota
        skipQuotaCheck: true,
      });

      const cards = res.cards || [];
      if (cards.length > 0) searchesWithResults++;
      if (res.osrmUsed) osrmUsedCount++;
      if (res.providerFailed) providerErrors++;

      let hCount = 0;
      let pCount = 0;
      for (const c of cards) {
        totalCards++;
        if (c.openStatus && c.openStatus !== 'UNKNOWN') {
          hCount++;
          cardsWithHours++;
        }
        if (c.price && c.price !== 'Price not listed') {
          pCount++;
          cardsWithPrices++;
        }
      }

      console.log(
        `  [${i + 1}/10] "${qText}" -> ${cards.length} results (r=${res.searchedRadiusKm}km${res.widenedFromKm ? ` widened` : ''}, hours=${hCount}/${cards.length}, price=${pCount}/${cards.length}, osrm=${res.osrmUsed ? 'yes' : 'no'}${res.providerFailed ? ', extFail' : ''})`
      );
      // Polite spacing for public overpass-api.de slot rate limits during a 30-query batch
      await new Promise((r) => setTimeout(r, 3500));
    }

    summary.push({
      city,
      searchesRun: 10,
      searchesWithResults,
      totalCards,
      cardsWithHours,
      cardsWithPrices,
      osrmUsedCount,
      providerErrors,
    });
  }

  console.log('\n=== REAL CITY SEARCH SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
