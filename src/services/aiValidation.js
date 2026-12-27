const logger = require('../utils/logger');

const SLOT_NAMES = ['morning', 'afternoon', 'evening'];

class AIValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'AIValidationError';
    }
}

/**
 * Unicode-safe spot name normalization: strips diacritics, punctuation,
 * collapses whitespace, lowercases. Used for both DB spots and LLM output
 * so both sides match under the same rules.
 */
function normalizeSpotName(name) {
    if (name === null || name === undefined) return '';
    return String(name)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/['’‘‛`]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function buildSpotIndex(spots) {
    const index = new Map();
    for (const spot of spots || []) {
        const key = normalizeSpotName(spot.name);
        if (key && !index.has(key)) index.set(key, spot);
    }
    return index;
}

/**
 * Resolve an LLM-produced spot name to a real spot.
 * Exact normalized match first, then conservative containment fallback.
 */
function resolveSpot(rawName, index) {
    const norm = normalizeSpotName(rawName);
    if (!norm) return null;
    if (index.has(norm)) return index.get(norm);
    if (norm.length >= 4) {
        for (const [key, spot] of index.entries()) {
            if (key.length >= 4 && (key.includes(norm) || norm.includes(key))) {
                return spot;
            }
        }
    }
    return null;
}

/**
 * Sanitize one itinerary day in place-safe fashion:
 * - Requires a slots object.
 * - Coerces each slot into an array of spot objects.
 * - Drops hallucinated spots (not resolvable against the allowed list),
 *   recording them in stats.
 * - Rewrites resolved spot names to their canonical DB names.
 */
function sanitizeDay(day, index, dayNum, stats) {
    if (!day || typeof day !== 'object' || Array.isArray(day)) {
        throw new AIValidationError(`Day ${dayNum} is not a valid object.`);
    }
    const rawSlots = (day.slots && typeof day.slots === 'object' && !Array.isArray(day.slots)) ? day.slots : null;
    if (!rawSlots) {
        throw new AIValidationError(`Day ${dayNum} is missing a valid "slots" object.`);
    }

    const slots = {};
    const slotKeys = new Set([...SLOT_NAMES, ...Object.keys(rawSlots)]);

    for (const slotName of slotKeys) {
        const raw = rawSlots[slotName];
        const arr = Array.isArray(raw) ? raw : (raw !== null && raw !== undefined ? [raw] : []);

        slots[slotName] = arr
            .filter(item => item !== null && item !== undefined)
            .map(item => {
                const obj = typeof item === 'string' ? { spot: item } : item;
                if (typeof obj !== 'object' || Array.isArray(obj)) return null;
                if (!obj.spot) return obj; // free-time / unnamed blocks are allowed
                const matched = resolveSpot(obj.spot, index);
                if (!matched) {
                    stats.hallucinated.push(String(obj.spot));
                    return null;
                }
                if (matched.name !== obj.spot) {
                    stats.corrected.push({ from: String(obj.spot), to: matched.name });
                }
                return { ...obj, spot: matched.name };
            })
            .filter(Boolean);
    }

    return {
        ...day,
        day: dayNum,
        theme: typeof day.theme === 'string' && day.theme ? day.theme : `Day ${dayNum}`,
        slots,
    };
}

/**
 * Validate + sanitize a full LLM itinerary response against the spots that
 * were actually offered in the prompt. Throws AIValidationError on structural
 * failure (caller may retry); silently drops hallucinated spots otherwise.
 */
function validateAndSanitizeItinerary(result, spots, { tripLength, context = 'itinerary' } = {}) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new AIValidationError('AI response is not a JSON object.');
    }
    if (!Array.isArray(result.itinerary) || result.itinerary.length === 0) {
        throw new AIValidationError('AI response is missing a non-empty "itinerary" array.');
    }

    const index = buildSpotIndex(spots);
    const stats = { hallucinated: [], corrected: [] };

    const limit = tripLength && tripLength > 0 ? tripLength : result.itinerary.length;
    const days = result.itinerary.slice(0, limit).map((day, idx) => sanitizeDay(day, index, idx + 1, stats));

    const totalSpots = days.reduce((sum, d) => {
        return sum + Object.values(d.slots).reduce((s, arr) => s + arr.filter(i => i.spot).length, 0);
    }, 0);
    if (totalSpots === 0) {
        throw new AIValidationError('AI response contained no valid spots after grounding validation.');
    }

    if (stats.hallucinated.length > 0) {
        logger.warn(`AI grounding [${context}]: dropped ${stats.hallucinated.length} hallucinated spot(s): ${[...new Set(stats.hallucinated)].join(', ')}`);
    }
    if (stats.corrected.length > 0) {
        logger.info(`AI grounding [${context}]: fuzzy-corrected ${stats.corrected.length} spot name(s).`);
    }

    result.itinerary = days;
    return { result, stats };
}

/**
 * Validate + sanitize a single generated day (sequential/streaming path).
 * Zero-spot days are allowed here (transit / no-remaining-spots days).
 */
function validateAndSanitizeDay(day, spots, dayNum, context = 'day') {
    const index = buildSpotIndex(spots);
    const stats = { hallucinated: [], corrected: [] };
    const sanitized = sanitizeDay(day, index, dayNum, stats);

    if (stats.hallucinated.length > 0) {
        logger.warn(`AI grounding [${context} ${dayNum}]: dropped ${stats.hallucinated.length} hallucinated spot(s): ${[...new Set(stats.hallucinated)].join(', ')}`);
    }
    return sanitized;
}

module.exports = {
    AIValidationError,
    normalizeSpotName,
    validateAndSanitizeItinerary,
    validateAndSanitizeDay,
};
