const { calculateScores, normalizeScores, determineArchetypes, matchSpotToDNA } = require('../services/travelerDna.service');
const assert = require('assert');

async function runTests() {
  console.log('Running Traveler DNA Tests...');

  // 1. Test Normalization
  const rawScores = { adventure: 50, relaxation: 0, luxury: -25, budget: 10 };
  const normalized = normalizeScores(rawScores);
  assert.strictEqual(normalized.adventure, 100, 'Max raw score should normalize to 100');
  assert.strictEqual(normalized.relaxation, 50, 'Zero raw score should normalize to 50');
  assert.strictEqual(normalized.luxury, 25, 'Negative raw score should normalize properly');
  assert.strictEqual(normalized.budget, 60, 'Positive raw score should normalize properly');
  console.log('✓ Normalization tests passed');

  // 2. Test Archetype Selection
  const highAdventure = { adventure: 90, nature: 80, relaxation: 20 };
  const arch1 = determineArchetypes(highAdventure);
  assert.strictEqual(arch1.primary, 'ADVENTURE_SEEKER');
  assert.strictEqual(arch1.secondary, 'NATURE_SEEKER');

  const balanced = { planning: 85, nature: 80, food: 75 };
  const arch2 = determineArchetypes(balanced);
  assert.strictEqual(arch2.primary, 'BALANCED_EXPLORER');
  assert.strictEqual(arch2.secondary, 'NATURE_SEEKER');
  console.log('✓ Archetype matching tests passed');

  // 3. Test Spot Matching
  const profile = { scores: { adventure: 80, culture: 20 } };
  const spot = { id: 'spot1', tags: ['trek', 'adventure'], difficultyLevel: 'hard' };
  const match = matchSpotToDNA(profile, spot);
  assert.ok(match.matchScore > 50, 'High adventure DNA matching adventure spot should boost score');
  assert.ok(match.reasons.length > 0, 'Should have matching reasons');
  console.log('✓ Spot recommendation matching passed');

  console.log('All tests passed successfully! 🚀');
}

runTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
