/**
 * Golden-set eval for the AI itinerary pipeline's deterministic layers.
 * Run: npm run test:ai
 *
 * Guards against regressions in grounding validation, pacing repair and
 * travel-time enrichment when prompts or parsing logic change.
 * No network calls — exercises the code that processes LLM output.
 */
const assert = require('assert');
const { validateAndSanitizeItinerary, validateAndSanitizeDay, normalizeSpotName, AIValidationError } = require('../services/aiValidation');
const { enforcePacing, enrichTravelTimes, enforceSlotAffinity, optimizeSlotOrder, getPreferredSlot, removeClosedDaySpots, relocateForOpeningHours, budgetSlotCapacity, anchorTimes, isSpotClosedOn, PACING_RULES } = require('../services/itineraryPostProcess');

const SPOTS = [
    { id: 's1', name: 'Elephant Falls', latitude: 25.5372, longitude: 91.8222 },
    { id: 's2', name: "Ward's Lake", latitude: 25.5768, longitude: 91.8836 },
    { id: 's3', name: 'Umiam Lake', latitude: 25.6521, longitude: 91.8944 },
    { id: 's4', name: 'Café Shillong', latitude: 25.574, longitude: 91.8805 },
    { id: 's5', name: 'Laitlum Canyons', latitude: 25.5031, longitude: 91.9628 },
    { id: 's6', name: 'Don Bosco Museum', latitude: 25.5744, longitude: 91.8698 },
];

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  PASS  ${name}`);
    } catch (err) {
        failed++;
        console.error(`  FAIL  ${name}\n        ${err.message}`);
    }
}

// ─── Grounding validation ────────────────────────────────────────────────

test('accepts a fully grounded itinerary', () => {
    const resp = {
        itinerary: [{
            day: 1, theme: 'T',
            slots: { morning: [{ spot: 'Elephant Falls' }], afternoon: [{ spot: "Ward's Lake" }], evening: [] },
        }],
    };
    const { result, stats } = validateAndSanitizeItinerary(resp, SPOTS, { tripLength: 1 });
    assert.strictEqual(stats.hallucinated.length, 0);
    assert.strictEqual(result.itinerary[0].slots.morning[0].spot, 'Elephant Falls');
});

test('drops hallucinated spots but keeps valid ones', () => {
    const resp = {
        itinerary: [{
            day: 1, theme: 'T',
            slots: { morning: [{ spot: 'Hogwarts Castle' }, { spot: 'Umiam Lake' }], afternoon: [], evening: [] },
        }],
    };
    const { result, stats } = validateAndSanitizeItinerary(resp, SPOTS, { tripLength: 1 });
    assert.deepStrictEqual(stats.hallucinated, ['Hogwarts Castle']);
    assert.strictEqual(result.itinerary[0].slots.morning.length, 1);
});

test('rewrites fuzzy names to canonical DB names (unicode/apostrophes/case)', () => {
    const resp = {
        itinerary: [{
            day: 1, theme: 'T',
            slots: { morning: [{ spot: 'wards lake' }, { spot: 'CAFE SHILLONG' }], afternoon: [], evening: [] },
        }],
    };
    const { result } = validateAndSanitizeItinerary(resp, SPOTS, { tripLength: 1 });
    const names = result.itinerary[0].slots.morning.map(i => i.spot);
    assert.deepStrictEqual(names, ["Ward's Lake", 'Café Shillong']);
});

test('coerces non-array slot values into arrays', () => {
    const resp = { itinerary: [{ day: 1, slots: { morning: { spot: 'Umiam Lake' }, afternoon: null, evening: [] } }] };
    const { result } = validateAndSanitizeItinerary(resp, SPOTS, { tripLength: 1 });
    assert.ok(Array.isArray(result.itinerary[0].slots.morning));
    assert.ok(Array.isArray(result.itinerary[0].slots.afternoon));
});

test('throws on missing itinerary array', () => {
    assert.throws(() => validateAndSanitizeItinerary({ foo: 1 }, SPOTS, {}), AIValidationError);
});

test('throws when every spot is hallucinated', () => {
    const resp = { itinerary: [{ day: 1, slots: { morning: [{ spot: 'Narnia' }], afternoon: [], evening: [] } }] };
    assert.throws(() => validateAndSanitizeItinerary(resp, SPOTS, {}), AIValidationError);
});

test('truncates itinerary to tripLength', () => {
    const day = { day: 1, slots: { morning: [{ spot: 'Umiam Lake' }], afternoon: [], evening: [] } };
    const resp = { itinerary: [day, { ...day }, { ...day }] };
    const { result } = validateAndSanitizeItinerary(resp, SPOTS, { tripLength: 2 });
    assert.strictEqual(result.itinerary.length, 2);
});

test('single-day validation allows zero-spot transit days', () => {
    const day = { day: 3, theme: 'Transit', slots: { morning: [], afternoon: [], evening: [] } };
    const sanitized = validateAndSanitizeDay(day, SPOTS, 3);
    assert.strictEqual(sanitized.day, 3);
});

// ─── Pacing repair ───────────────────────────────────────────────────────

function mkItem(spot, score) {
    const dbSpot = SPOTS.find(s => s.name === spot);
    return { id: dbSpot?.id, spot, name: spot, importanceScore: score, latitude: dbSpot?.latitude, longitude: dbSpot?.longitude };
}

test('Relaxed style trims slots to 1 spot, keeping highest importance', () => {
    const days = [{
        day: 1,
        slots: { morning: [mkItem('Elephant Falls', 6), mkItem('Umiam Lake', 9)], afternoon: [mkItem("Ward's Lake", 7)], evening: [mkItem('Café Shillong', 5)] },
    }];
    enforcePacing(days, 'Relaxed');
    assert.strictEqual(days[0].slots.morning.length, 1);
    assert.strictEqual(days[0].slots.morning[0].name, 'Umiam Lake');
    const total = days[0].slots.morning.length + days[0].slots.afternoon.length + days[0].slots.evening.length;
    assert.ok(total <= PACING_RULES.Relaxed.perDay, `total ${total} exceeds cap`);
});

test('removes duplicate spots across days', () => {
    const days = [
        { day: 1, slots: { morning: [mkItem('Elephant Falls', 8)], afternoon: [], evening: [] } },
        { day: 2, slots: { morning: [mkItem('Elephant Falls', 8)], afternoon: [mkItem('Umiam Lake', 7)], evening: [] } },
    ];
    enforcePacing(days, 'Balanced');
    assert.strictEqual(days[1].slots.morning.length, 0);
    assert.strictEqual(days[1].slots.afternoon.length, 1);
});

// ─── Travel time enrichment ──────────────────────────────────────────────

test('computes deterministic travel times from coordinates', () => {
    const days = [{
        day: 1,
        slots: { morning: [mkItem('Elephant Falls', 8)], afternoon: [mkItem("Ward's Lake", 7)], evening: [] },
    }];
    enrichTravelTimes(days);
    const first = days[0].slots.morning[0];
    assert.match(first.travelTimeToNext, /^\d+ mins$/);
    assert.ok(first.travelDistanceKm > 0);
    assert.strictEqual(days[0].slots.afternoon[0].travelTimeToNext, null);
});

test('keeps LLM estimate when coordinates are missing', () => {
    const days = [{
        day: 1,
        slots: { morning: [{ name: 'X', travelTimeToNext: '20 mins' }], afternoon: [{ name: 'Y' }], evening: [] },
    }];
    enrichTravelTimes(days);
    assert.strictEqual(days[0].slots.morning[0].travelTimeToNext, '20 mins');
});

// ─── Normalizer ──────────────────────────────────────────────────────────

test('normalizeSpotName handles diacritics, apostrophes, punctuation', () => {
    assert.strictEqual(normalizeSpotName("  Café  Mawlynnong's! "), 'cafe mawlynnongs');
    assert.strictEqual(normalizeSpotName("Ward's Lake"), normalizeSpotName('Wards Lake'));
});

// ─── Time-of-day realism ─────────────────────────────────────────────────

test('detects preferred slot from name keywords and curator field', () => {
    assert.strictEqual(getPreferredSlot({ name: 'Tiger Hill Sunrise Point' }), 'morning');
    assert.strictEqual(getPreferredSlot({ name: 'Sunset View Deck' }), 'evening');
    assert.strictEqual(getPreferredSlot({ name: 'Night Market Walk' }), 'evening');
    assert.strictEqual(getPreferredSlot({ name: 'City Museum', recommendedVisitSlot: 'afternoon' }), 'afternoon');
    assert.strictEqual(getPreferredSlot({ name: 'City Museum', recommendedVisitSlot: 'anytime' }), null);
});

test('moves sunrise spot to morning (first) and sunset spot to evening (last)', () => {
    const days = [{
        day: 1,
        slots: {
            morning: [{ name: 'City Palace', latitude: 1, longitude: 1 }],
            afternoon: [{ name: 'Sunrise Viewpoint', latitude: 1.1, longitude: 1.1 }],
            evening: [],
        },
    }];
    // Also drop a sunset spot into the morning
    days[0].slots.morning.push({ name: 'Sunset Cliff', latitude: 1.2, longitude: 1.2 });

    enforceSlotAffinity(days);
    assert.strictEqual(days[0].slots.morning[0].name, 'Sunrise Viewpoint', 'sunrise leads the morning');
    assert.ok(!days[0].slots.afternoon.some(i => i.name === 'Sunrise Viewpoint'));
    assert.strictEqual(days[0].slots.evening[days[0].slots.evening.length - 1].name, 'Sunset Cliff', 'sunset closes the evening');
    assert.ok(!days[0].slots.morning.some(i => i.name === 'Sunset Cliff'));
});

test('nearest-neighbor ordering minimizes backtracking within a slot', () => {
    // Three spots on a line: A(0,0) C(0,0.1) B(0,0.5) — LLM ordered A,B,C
    const days = [{
        day: 1,
        slots: {
            morning: [
                { name: 'A', latitude: 0, longitude: 0 },
                { name: 'B', latitude: 0, longitude: 0.5 },
                { name: 'C', latitude: 0, longitude: 0.1 },
            ],
            afternoon: [],
            evening: [],
        },
    }];
    optimizeSlotOrder(days);
    assert.deepStrictEqual(days[0].slots.morning.map(i => i.name), ['A', 'C', 'B']);
});

test('geo clustering groups nearby spots into the same day', () => {
    const { computeGeoClusters, assignSpotsToDays } = require('../services/ai.service');
    // Two tight groups ~50km apart
    const groupA = [
        { id: 'a1', name: 'A1', latitude: 25.50, longitude: 91.80 },
        { id: 'a2', name: 'A2', latitude: 25.51, longitude: 91.81 },
        { id: 'a3', name: 'A3', latitude: 25.52, longitude: 91.82 },
    ];
    const groupB = [
        { id: 'b1', name: 'B1', latitude: 25.20, longitude: 91.40 },
        { id: 'b2', name: 'B2', latitude: 25.21, longitude: 91.41 },
        { id: 'b3', name: 'B3', latitude: 25.22, longitude: 91.42 },
    ];
    const clusters = computeGeoClusters([...groupA, ...groupB], 2);
    assert.strictEqual(clusters.length, 2);
    for (const cluster of clusters) {
        const prefixes = new Set(cluster.spots.map(s => s.id[0]));
        assert.strictEqual(prefixes.size, 1, `cluster mixes areas: ${cluster.spots.map(s => s.id).join(',')}`);
    }

    const assignments = assignSpotsToDays([...groupA, ...groupB], 2, 3);
    assert.strictEqual(assignments.length, 2);
    assert.ok(assignments.every(day => day.length >= 3));
});

// ─── Calendar & schedule realism ───────────────────────────────────────

test('isSpotClosedOn matches weekday names and short forms', () => {
    const monday = new Date('2026-09-28'); // a Monday
    assert.strictEqual(isSpotClosedOn({ closedDays: ['Monday'] }, monday), true);
    assert.strictEqual(isSpotClosedOn({ closedDays: ['mon'] }, monday), true);
    assert.strictEqual(isSpotClosedOn({ closedDays: ['Tuesday'] }, monday), false);
    assert.strictEqual(isSpotClosedOn({ closedDays: [] }, monday), false);
});

test('removes spots scheduled on their closed weekday', () => {
    // Trip starts Sunday 2026-09-27 → Day 2 is Monday
    const days = [
        { day: 1, slots: { morning: [{ name: 'Museum', closedDays: ['Monday'] }], afternoon: [], evening: [] } },
        { day: 2, slots: { morning: [{ name: 'Museum', closedDays: ['Monday'] }, { name: 'Lake', closedDays: [] }], afternoon: [], evening: [] } },
    ];
    removeClosedDaySpots(days, '2026-09-27');
    assert.strictEqual(days[0].slots.morning.length, 1, 'open on Sunday — kept');
    assert.deepStrictEqual(days[1].slots.morning.map(i => i.name), ['Lake'], 'Monday-closed museum removed from Monday');
});

test('relocates a late-opening spot out of the morning slot', () => {
    const days = [{
        day: 1,
        slots: {
            morning: [{ name: 'Light Museum', openingTime: '16:00', closingTime: '21:00' }],
            afternoon: [],
            evening: [],
        },
    }];
    relocateForOpeningHours(days);
    assert.strictEqual(days[0].slots.morning.length, 0);
    assert.strictEqual(days[0].slots.evening.length, 1, 'moved to the slot overlapping 16:00-21:00');
});

test('slot capacity budgeting spills physically impossible schedules', () => {
    // Morning window is 210 min; three 90-min visits + travel cannot fit
    const mk = (name, lat) => ({ name, latitude: lat, longitude: 91.8, visitDurationMinutes: 90 });
    const days = [{
        day: 1,
        slots: { morning: [mk('A', 25.50), mk('B', 25.51), mk('C', 25.52)], afternoon: [], evening: [] },
    }];
    budgetSlotCapacity(days);
    assert.ok(days[0].slots.morning.length < 3, 'morning trimmed');
    assert.ok(days[0].slots.afternoon.length >= 1, 'overflow spilled to afternoon');
});

test('anchorTimes produces a concrete, opening-hours-aware schedule', () => {
    const days = [{
        day: 1,
        slots: {
            morning: [
                { name: 'Falls', visitDurationMinutes: 60, travelTimeToNext: '15 mins', latitude: 1, longitude: 1 },
                { name: 'Palace', visitDurationMinutes: 90, openingTime: '11:00', latitude: 1.1, longitude: 1.1 },
            ],
            afternoon: [],
            evening: [],
        },
    }];
    anchorTimes(days);
    const [falls, palace] = days[0].slots.morning;
    assert.strictEqual(falls.startTime, '09:00');
    assert.strictEqual(falls.endTime, '10:00');
    assert.strictEqual(palace.startTime, '11:00', 'waits for the palace to open (10:15 arrival → 11:00 start)');
    assert.strictEqual(palace.endTime, '12:30');
});

// ─── Async tests + summary ───────────────────────────────────────────────

(async () => {
    // Real-routing enrichment must fall back to haversine when routing is off
    process.env.ROUTING_ENABLED = 'false';
    const { enrichTravelTimesSmart } = require('../services/itineraryPostProcess');
    const days = [{
        day: 1,
        slots: {
            morning: [
                { id: 'x1', name: 'A', latitude: 25.50, longitude: 91.80, visitDurationMinutes: 60 },
                { id: 'x2', name: 'B', latitude: 25.55, longitude: 91.85, visitDurationMinutes: 60 },
            ],
            afternoon: [], evening: [],
        },
    }];
    try {
        await enrichTravelTimesSmart(days);
        const first = days[0].slots.morning[0];
        assert.match(first.travelTimeToNext, /^\d+ mins$/);
        assert.strictEqual(first.travelTimeSource, 'estimate');
        passed++;
        console.log('  PASS  smart travel enrichment falls back to haversine when routing disabled');
    } catch (err) {
        failed++;
        console.error(`  FAIL  smart travel enrichment fallback\n        ${err.message}`);
    }

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
})();

