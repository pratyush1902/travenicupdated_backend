const { normalizeSpotName } = require('./aiValidation');

const SLOT_ORDER = ['morning', 'afternoon', 'evening'];

// Pacing caps per travel style: max spots per slot / per day
const PACING_RULES = {
    Relaxed: { perSlot: 1, perDay: 3 },
    Balanced: { perSlot: 2, perDay: 4 },
    Packed: { perSlot: 3, perDay: 6 },
};

function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}

// ─── Time-of-day realism ──────────────────────────────────────────────────

const SLOT_KEYWORDS = {
    morning: ['sunrise', 'dawn', 'early morning', 'daybreak', 'bird watching', 'birdwatching'],
    evening: ['sunset', 'dusk', 'night market', 'nightlife', 'night view', 'evening aarti', 'light show', 'night safari', 'stargazing'],
};

/**
 * Determine the slot a spot realistically belongs to.
 * Name/tag keywords (sunrise/sunset etc.) win over the curator's
 * recommendedVisitSlot; 'anytime' means no constraint.
 */
function getPreferredSlot(item) {
    const haystack = `${item.name || item.spot || ''} ${Array.isArray(item.tags) ? item.tags.join(' ') : ''} ${item.recommendedVisitSlot || ''}`.toLowerCase();

    for (const [slot, keywords] of Object.entries(SLOT_KEYWORDS)) {
        if (keywords.some(kw => haystack.includes(kw))) return slot;
    }
    const rec = (item.recommendedVisitSlot || '').toLowerCase();
    if (SLOT_ORDER.includes(rec)) return rec;
    return null; // flexible
}

/**
 * Move spots to their realistic slot: a sunrise point scheduled in the
 * afternoon gets moved to that day's morning slot (front of the queue for
 * sunrise, back for sunset). The LLM is told these rules but this pass
 * guarantees them.
 */
function enforceSlotAffinity(days) {
    for (const day of days || []) {
        if (!day.slots) continue;
        for (const slot of SLOT_ORDER) {
            const keep = [];
            for (const item of day.slots[slot] || []) {
                const preferred = getPreferredSlot(item);
                if (!preferred || preferred === slot || !day.slots[preferred]) {
                    keep.push(item);
                    continue;
                }
                // Sunrise-type spots lead their slot; sunset-type close it
                if (preferred === 'morning') day.slots[preferred].unshift(item);
                else day.slots[preferred].push(item);
            }
            day.slots[slot] = keep;
        }
    }
    return days;
}

// ─── Route ordering ───────────────────────────────────────────────────────

// Realistic daily time windows per slot (aligned with saveItinerary defaults)
const SLOT_WINDOWS = {
    morning: { start: '09:00', end: '12:30' },
    afternoon: { start: '13:30', end: '17:30' },
    evening: { start: '18:00', end: '21:30' },
};

function toMinutes(hm) {
    if (!hm || typeof hm !== 'string' || !hm.includes(':')) return null;
    const [h, m] = hm.split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return h * 60 + m;
}

function toHM(minutes) {
    const h = Math.floor(minutes / 60) % 24;
    const m = Math.round(minutes % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Whether a spot is closed on the given date, based on its closedDays list. */
function isSpotClosedOn(spot, date) {
    const closed = Array.isArray(spot?.closedDays) ? spot.closedDays : [];
    if (closed.length === 0) return false;
    const weekday = WEEKDAYS[date.getDay()];
    return closed.some(d => {
        const norm = String(d).toLowerCase().trim();
        return norm === weekday || weekday.startsWith(norm);
    });
}

/**
 * Drop spots that are closed on the actual calendar date of their day
 * (e.g. a museum closed on Mondays scheduled for a Monday).
 */
function removeClosedDaySpots(days, startDate) {
    if (!startDate) return days;
    const base = new Date(startDate);
    if (Number.isNaN(base.getTime())) return days;

    for (const day of days || []) {
        if (!day.slots) continue;
        const dayDate = new Date(base);
        dayDate.setDate(base.getDate() + ((day.day || 1) - 1));
        for (const slot of Object.keys(day.slots)) {
            day.slots[slot] = (day.slots[slot] || []).filter(item => !isSpotClosedOn(item, dayDate));
        }
    }
    return days;
}

/**
 * Move spots to a slot whose time window overlaps their opening hours
 * (a spot opening at 16:00 can't be a morning visit). Slot-affinity
 * (sunrise/sunset) wins over opening hours, which usually agree anyway.
 */
function relocateForOpeningHours(days) {
    for (const day of days || []) {
        if (!day.slots) continue;
        for (const slot of SLOT_ORDER) {
            const window = SLOT_WINDOWS[slot];
            const keep = [];
            for (const item of day.slots[slot] || []) {
                const opens = toMinutes(item.openingTime);
                const closes = toMinutes(item.closingTime);
                if (getPreferredSlot(item)) { keep.push(item); continue; } // affinity-pinned
                const windowStart = toMinutes(window.start);
                const windowEnd = toMinutes(window.end);
                const fits =
                    (opens == null || opens < windowEnd - 30) &&
                    (closes == null || closes > windowStart + 30);
                if (fits) { keep.push(item); continue; }

                // Move to the slot with the largest overlap with open hours
                let target = null;
                let bestOverlap = 0;
                for (const s of SLOT_ORDER) {
                    const w = SLOT_WINDOWS[s];
                    const overlap = Math.min(closes ?? Infinity, toMinutes(w.end)) - Math.max(opens ?? 0, toMinutes(w.start));
                    if (overlap > bestOverlap) { bestOverlap = overlap; target = s; }
                }
                if (target && target !== slot && bestOverlap >= 45 && day.slots[target]) {
                    day.slots[target].push(item);
                } else {
                    keep.push(item); // no better slot — leave in place
                }
            }
            day.slots[slot] = keep;
        }
    }
    return days;
}

/**
 * Capacity budgeting: a slot only has so many minutes. If visit durations +
 * travel exceed the window, overflow items spill to the next slot (if it has
 * time) or are dropped, lowest importance first. Prevents physically
 * impossible schedules like three 90-minute forts in one morning.
 */
function budgetSlotCapacity(days) {
    const travelMins = (a, b) => {
        if (!a || !b || a.latitude == null || b.latitude == null) return 10;
        const km = haversineKm(a.latitude, a.longitude, b.latitude, b.longitude);
        return Math.max(5, Math.round((km / 25) * 60 + 5));
    };

    for (const day of days || []) {
        if (!day.slots) continue;
        for (let sIdx = 0; sIdx < SLOT_ORDER.length; sIdx++) {
            const slot = SLOT_ORDER[sIdx];
            const window = SLOT_WINDOWS[slot];
            const capacity = toMinutes(window.end) - toMinutes(window.start);
            const items = day.slots[slot] || [];

            let used = 0;
            const kept = [];
            const overflow = [];
            for (let i = 0; i < items.length; i++) {
                const visit = items[i].visitDurationMinutes || 60;
                const travel = kept.length > 0 ? travelMins(kept[kept.length - 1], items[i]) : 0;
                if (used + travel + visit <= capacity || kept.length === 0) {
                    used += travel + visit;
                    kept.push(items[i]);
                } else {
                    overflow.push(items[i]);
                }
            }

            day.slots[slot] = kept;
            if (overflow.length > 0) {
                const nextSlot = SLOT_ORDER[sIdx + 1];
                if (nextSlot && day.slots[nextSlot]) {
                    // Spill forward — the next slot's own budgeting pass will re-check
                    day.slots[nextSlot].unshift(...overflow.filter(i => getPreferredSlot(i) !== 'morning'));
                }
                // Morning-pinned overflow (sunrise) can't move later — dropped
            }
        }
    }
    return days;
}

/**
 * Anchor every item to a concrete start/end time: slot window start, waiting
 * for the spot's opening time if needed, advancing by visit duration +
 * computed travel time. Turns slot buckets into a real schedule.
 */
function anchorTimes(days) {
    for (const day of days || []) {
        if (!day.slots) continue;
        for (const slot of SLOT_ORDER) {
            const window = SLOT_WINDOWS[slot];
            let cursor = toMinutes(window.start);
            const items = day.slots[slot] || [];
            for (const item of items) {
                const opens = toMinutes(item.openingTime);
                if (opens != null && opens > cursor) cursor = opens; // wait for opening
                const visit = item.visitDurationMinutes || 60;
                item.startTime = toHM(cursor);
                item.endTime = toHM(cursor + visit);
                cursor += visit;
                const travelMatch = /^(\d+)\s*mins?/.exec(item.travelTimeToNext || '');
                if (travelMatch) cursor += parseInt(travelMatch[1]);
            }
        }
    }
    return days;
}

/**
 * Nearest-neighbor reorder inside each slot, chaining from the previous
 * slot's last spot, to minimize backtracking within a day. Items pinned by
 * slot affinity keep their position (sunrise first, sunset last).
 */
function optimizeSlotOrder(days) {
    for (const day of days || []) {
        if (!day.slots) continue;
        let anchor = null; // last positioned spot with coordinates

        for (const slot of SLOT_ORDER) {
            const items = day.slots[slot] || [];
            if (items.length <= 1) {
                anchor = items.find(i => i.latitude != null) || anchor;
                continue;
            }

            const pinnedFirst = items.filter(i => getPreferredSlot(i) === 'morning' && slot === 'morning');
            const pinnedLast = items.filter(i => getPreferredSlot(i) === 'evening' && slot === 'evening');
            const flexible = items.filter(i => !pinnedFirst.includes(i) && !pinnedLast.includes(i));

            const ordered = [];
            let current = pinnedFirst.length ? pinnedFirst[pinnedFirst.length - 1] : anchor;
            const remaining = [...flexible];
            while (remaining.length > 0) {
                let bestIdx = 0;
                if (current && current.latitude != null) {
                    let bestDist = Infinity;
                    for (let i = 0; i < remaining.length; i++) {
                        const cand = remaining[i];
                        if (cand.latitude == null) continue;
                        const d = haversineKm(current.latitude, current.longitude, cand.latitude, cand.longitude);
                        if (d < bestDist) { bestDist = d; bestIdx = i; }
                    }
                }
                current = remaining.splice(bestIdx, 1)[0];
                ordered.push(current);
            }

            day.slots[slot] = [...pinnedFirst, ...ordered, ...pinnedLast];
            const withCoords = [...day.slots[slot]].reverse().find(i => i.latitude != null);
            if (withCoords) anchor = withCoords;
        }
    }
    return days;
}

/**
 * Overwrite LLM-guessed travelTimeToNext with deterministic estimates from
 * coordinates (assumes ~25 km/h average local travel + 5 min buffer).
 * Operates on mapped itinerary days (items with latitude/longitude).
 */
function enrichTravelTimes(days) {
    for (const day of days || []) {
        // Flatten the day's spots in visit order across slots
        const ordered = [];
        for (const slot of SLOT_ORDER) {
            for (const item of day.slots?.[slot] || []) {
                ordered.push(item);
            }
        }

        for (let i = 0; i < ordered.length; i++) {
            const curr = ordered[i];
            const next = ordered[i + 1];
            if (!next) {
                curr.travelTimeToNext = null;
                continue;
            }
            if (curr.latitude == null || curr.longitude == null || next.latitude == null || next.longitude == null) {
                continue; // keep the LLM's estimate when coordinates are missing
            }
            const km = haversineKm(curr.latitude, curr.longitude, next.latitude, next.longitude);
            const minutes = Math.max(5, Math.round(((km / 25) * 60 + 5) / 5) * 5);
            curr.travelTimeToNext = `${minutes} mins`;
            curr.travelDistanceKm = Math.round(km * 10) / 10;
        }
    }
    return days;
}

/**
 * Like enrichTravelTimes, but prefers real road routes (OSRM, cached in the
 * TravelRoute table) over haversine estimates — crucial in hill terrain where
 * winding roads can be 3x the straight-line distance. Falls back to haversine
 * per pair when routing is unavailable.
 */
async function enrichTravelTimesSmart(days) {
    const { getRoute } = require('./routing.service'); // lazy: keeps tests DB-free
    for (const day of days || []) {
        const ordered = [];
        for (const slot of SLOT_ORDER) {
            for (const item of day.slots?.[slot] || []) ordered.push(item);
        }

        for (let i = 0; i < ordered.length; i++) {
            const curr = ordered[i];
            const next = ordered[i + 1];
            if (!next) {
                curr.travelTimeToNext = null;
                continue;
            }
            if (curr.latitude == null || next.latitude == null) continue;

            let route = null;
            try {
                route = await getRoute(curr, next);
            } catch { /* fall back */ }

            if (route) {
                curr.travelTimeToNext = `${route.travelTimeMinutes} mins`;
                curr.travelDistanceKm = route.distanceKm;
                curr.travelTimeSource = 'road';
            } else {
                const km = haversineKm(curr.latitude, curr.longitude, next.latitude, next.longitude);
                const minutes = Math.max(5, Math.round(((km / 25) * 60 + 5) / 5) * 5);
                curr.travelTimeToNext = `${minutes} mins`;
                curr.travelDistanceKm = Math.round(km * 10) / 10;
                curr.travelTimeSource = 'estimate';
            }
        }
    }
    return days;
}

/**
 * Deterministic constraint repair: the LLM is told the pacing rules but never
 * verifies them. This pass enforces them:
 * - Removes duplicate spots across the whole trip (keeps first occurrence).
 * - Trims slots/days that exceed the style's caps, dropping the
 *   lowest-importance spots first.
 */
function enforcePacing(days, travelStyle) {
    const rules = PACING_RULES[travelStyle] || PACING_RULES.Balanced;
    const seen = new Set();

    for (const day of days || []) {
        if (!day.slots) continue;

        // 1. Cross-trip dedupe
        for (const slot of Object.keys(day.slots)) {
            day.slots[slot] = (day.slots[slot] || []).filter(item => {
                const key = item.id || normalizeSpotName(item.spot || item.name);
                if (!key) return true; // free-time blocks
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
        }

        // 2. Per-slot cap (drop lowest importance first)
        for (const slot of Object.keys(day.slots)) {
            if (day.slots[slot].length > rules.perSlot) {
                day.slots[slot] = [...day.slots[slot]]
                    .sort((a, b) => (b.importanceScore || 0) - (a.importanceScore || 0))
                    .slice(0, rules.perSlot);
            }
        }

        // 3. Per-day cap
        let total = SLOT_ORDER.reduce((sum, s) => sum + (day.slots[s]?.length || 0), 0);
        if (total > rules.perDay) {
            // Collect all items with slot refs, keep the top perDay by importance
            const all = [];
            for (const slot of SLOT_ORDER) {
                for (const item of day.slots[slot] || []) all.push({ slot, item });
            }
            all.sort((a, b) => (b.item.importanceScore || 0) - (a.item.importanceScore || 0));
            const keep = new Set(all.slice(0, rules.perDay).map(e => e.item));
            for (const slot of SLOT_ORDER) {
                day.slots[slot] = (day.slots[slot] || []).filter(item => keep.has(item));
            }
        }
    }
    return days;
}

module.exports = {
    enrichTravelTimes,
    enrichTravelTimesSmart,
    enforcePacing,
    enforceSlotAffinity,
    optimizeSlotOrder,
    getPreferredSlot,
    haversineKm,
    removeClosedDaySpots,
    relocateForOpeningHours,
    budgetSlotCapacity,
    anchorTimes,
    isSpotClosedOn,
    PACING_RULES,
    SLOT_WINDOWS,
};
