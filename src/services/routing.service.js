const axios = require('axios');
const prisma = require('../config/database');
const logger = require('../utils/logger');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');
const { haversineKm } = require('./itineraryPostProcess');

// OSRM public demo server by default; self-host and set OSRM_URL for production scale.
// Every fetched spot-to-spot route is cached permanently in the TravelRoute table.
function getOsrmBaseUrl() {
    return (process.env.OSRM_URL || VTM_LIVE_CONFIG.osrmUrl || 'https://router.project-osrm.org').replace(/\/+$/, '');
}

// Per-process cache to avoid repeated DB lookups within one generation
const memoryCache = new Map();
const MEMORY_CACHE_MAX = 5000;

function cacheKey(a, b) {
    return a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
}

/**
 * Real road route between two spots: { distanceKm, travelTimeMinutes } or
 * null when unavailable (caller falls back to haversine).
 */
async function getRoute(a, b) {
    if (process.env.ROUTING_ENABLED === 'false') return null;
    if (!a?.id || !b?.id || a.latitude == null || b.latitude == null || a.id === b.id) return null;

    const key = cacheKey(a, b);
    if (memoryCache.has(key)) return memoryCache.get(key);

    // Tier 2: persistent cache (either direction — driving routes are ~symmetric)
    try {
        const cached = await prisma.travelRoute.findFirst({
            where: {
                travelMode: 'car',
                OR: [
                    { fromSpotId: a.id, toSpotId: b.id },
                    { fromSpotId: b.id, toSpotId: a.id },
                ],
            },
            select: { distanceKm: true, travelTimeMinutes: true },
        });
        if (cached) {
            memoryCache.set(key, cached);
            return cached;
        }
    } catch (err) {
        logger.warn('TravelRoute cache lookup failed:', err.message);
    }

    // Tier 3: OSRM
    try {
        const url = `${getOsrmBaseUrl()}/route/v1/driving/${a.longitude},${a.latitude};${b.longitude},${b.latitude}?overview=false`;
        const { data } = await axios.get(url, { timeout: 4000 });
        const route = data?.routes?.[0];
        if (!route || typeof route.duration !== 'number') return null;

        const result = {
            distanceKm: Math.round((route.distance / 1000) * 10) / 10,
            // +5 min buffer for parking/walking to the entrance
            travelTimeMinutes: Math.max(5, Math.round(route.duration / 60) + 5),
        };

        if (memoryCache.size >= MEMORY_CACHE_MAX) memoryCache.clear();
        memoryCache.set(key, result);

        // Persist for every future generation (unique-constraint races are fine)
        try {
            await prisma.travelRoute.create({
                data: {
                    fromSpotId: a.id,
                    toSpotId: b.id,
                    distanceKm: result.distanceKm,
                    travelTimeMinutes: result.travelTimeMinutes,
                    travelMode: 'car',
                },
            });
        } catch { /* duplicate or transient DB issue — memory cache still holds it */ }

        return result;
    } catch (err) {
        logger.warn(`OSRM routing unavailable (${err.message}) — falling back to haversine.`);
        return null;
    }
}

module.exports = {
    getRoute,
    getNearbyTravelTimesTable,
};

/**
 * Uncached OSRM table path for live user coordinates & nearby search.
 * - Uses ONE OSRM /table/v1/ request for all candidates.
 * - NEVER persists to TravelRoute, memoryCache, Redis, logs, or analytics.
 * - NEVER applies the +5 minute parking buffer or 5 minute minimum.
 * - Explicitly distinguishes driving vs estimated_drive; never mislabels driving as walking.
 */
async function getNearbyTravelTimesTable(
    origin,
    candidates,
    {
        timeoutMs = VTM_LIVE_CONFIG.externalPlacesTimeoutMs,
        httpGet = axios.get,
        osrmBaseUrl = getOsrmBaseUrl(),
    } = {}
) {
    const validCandidates = (Array.isArray(candidates) ? candidates : [])
        .filter((c) => typeof c?.lat === 'number' && typeof c?.lng === 'number')
        .slice(0, VTM_LIVE_CONFIG.osrmTableMaxCandidates || 25);

    const estimatesMap = new Map();
    if (!origin || typeof origin.lat !== 'number' || typeof origin.lng !== 'number' || validCandidates.length === 0) {
        return { results: estimatesMap, provider: 'none', osrmUsed: false };
    }

    const buildHaversineEstimates = () => {
        for (const c of validCandidates) {
            const distKm = Math.round(haversineKm(origin.lat, origin.lng, c.lat, c.lng) * 10) / 10;
            const estMinutes = Math.max(1, Math.round((distKm / 25) * 60));
            estimatesMap.set(c.key, {
                distanceKm: distKm,
                travelTimeMinutes: estMinutes,
                travelMode: 'estimated_drive',
                estimated: true,
            });
        }
        return estimatesMap;
    };

    if (process.env.ROUTING_ENABLED === 'false') {
        buildHaversineEstimates();
        return { results: estimatesMap, provider: 'haversine', osrmUsed: false };
    }

    try {
        const coords = [`${origin.lng},${origin.lat}`, ...validCandidates.map((c) => `${c.lng},${c.lat}`)].join(';');
        const destIndices = validCandidates.map((_, idx) => idx + 1).join(';');
        const url = `${String(osrmBaseUrl).replace(/\/+$/, '')}/table/v1/driving/${coords}?sources=0&destinations=${destIndices}&annotations=duration,distance`;

        const { data } = await httpGet(url, { timeout: timeoutMs });
        const durations = data?.durations?.[0];
        const distances = data?.distances?.[0];

        if (!Array.isArray(durations) || durations.length === 0) {
            buildHaversineEstimates();
            return { results: estimatesMap, provider: 'haversine', osrmUsed: false };
        }

        for (let i = 0; i < validCandidates.length; i++) {
            const cand = validCandidates[i];
            const sec = durations[i];
            const meters = Array.isArray(distances) ? distances[i] : null;
            if (typeof sec === 'number' && Number.isFinite(sec)) {
                const distanceKm = typeof meters === 'number' && Number.isFinite(meters)
                    ? Math.round((meters / 1000) * 10) / 10
                    : Math.round(haversineKm(origin.lat, origin.lng, cand.lat, cand.lng) * 10) / 10;
                const travelTimeMinutes = Math.max(1, Math.round(sec / 60));
                estimatesMap.set(cand.key, {
                    distanceKm,
                    travelTimeMinutes,
                    travelMode: 'driving',
                    estimated: false,
                });
            } else {
                const distKm = Math.round(haversineKm(origin.lat, origin.lng, cand.lat, cand.lng) * 10) / 10;
                estimatesMap.set(cand.key, {
                    distanceKm: distKm,
                    travelTimeMinutes: Math.max(1, Math.round((distKm / 25) * 60)),
                    travelMode: 'estimated_drive',
                    estimated: true,
                });
            }
        }

        return { results: estimatesMap, provider: 'osrm_table', osrmUsed: true };
    } catch (err) {
        logger.warn(`OSRM table fallback to haversine: ${sanitizeErrorMessage(err)}`);
        buildHaversineEstimates();
        return { results: estimatesMap, provider: 'haversine', osrmUsed: false };
    }
}
