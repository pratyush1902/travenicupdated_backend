const prisma = require('../config/database');
const logger = require('../utils/logger');
const { callGroq } = require('./ai.service');

function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Build the full recap payload for a trip: stats from real data
 * (visits, expenses, itinerary) + an AI-written story. Cached on Trip.recap.
 */
async function buildRecap(tripId, { refresh = false } = {}) {
    const trip = await prisma.trip.findUnique({
        where: { id: tripId },
        include: {
            destination: { select: { name: true } },
            destinations: { include: { destination: { select: { name: true } } }, orderBy: { orderIndex: 'asc' } },
            user: { select: { id: true, fullName: true } },
        },
    });
    if (!trip) return null;

    if (trip.recap && !refresh) return trip.recap;

    const totalDays = Math.max(1, Math.floor((new Date(trip.endDate) - new Date(trip.startDate)) / 86400000) + 1);
    const destinationNames = trip.destinations.length > 0
        ? trip.destinations.map(d => d.destination.name)
        : [trip.destination?.name].filter(Boolean);

    // Planned spots from the modern itinerary structure
    const blocks = await prisma.block.findMany({
        where: { slot: { day: { tripId } }, blockType: 'SPOT', spotId: { not: null } },
        select: { spotId: true },
    });
    const plannedSpotIds = [...new Set(blocks.map(b => b.spotId))];

    // Visited spots with coordinates for distance calculation
    const visits = await prisma.spotVisit.findMany({
        where: { tripId, userId: trip.userId },
        orderBy: { visitedAt: 'asc' },
    });
    const visitedSpotIds = [...new Set(visits.map(v => v.spotId))];
    const visitedSpots = visitedSpotIds.length > 0
        ? await prisma.travelSpot.findMany({
            where: { id: { in: visitedSpotIds } },
            select: { id: true, name: true, latitude: true, longitude: true, type: true, reviewScore: true },
        })
        : [];

    // Rough distance covered: chain visited spots in visit order
    let distanceKm = 0;
    const spotById = new Map(visitedSpots.map(s => [s.id, s]));
    const orderedVisited = visits.map(v => spotById.get(v.spotId)).filter(Boolean);
    for (let i = 1; i < orderedVisited.length; i++) {
        const a = orderedVisited[i - 1];
        const b = orderedVisited[i];
        if (a.latitude != null && b.latitude != null) {
            distanceKm += haversineKm(a.latitude, a.longitude, b.latitude, b.longitude);
        }
    }

    // Spend by category
    const expenses = await prisma.expense.findMany({
        where: { tripId },
        select: { amount: true, category: true, currency: true },
    });
    const totalSpend = Math.round(expenses.reduce((s, e) => s + e.amount, 0));
    const spendByCategory = {};
    for (const e of expenses) {
        spendByCategory[e.category] = Math.round((spendByCategory[e.category] || 0) + e.amount);
    }

    // Traveler DNA flavor
    const dnaProfile = await prisma.travelerDNAProfile.findFirst({
        where: { userId: trip.userId, isCurrent: true },
        select: { primaryArchetype: true },
    });

    const stats = {
        tripTitle: trip.title,
        travelerName: trip.user?.fullName || 'Traveler',
        destinations: destinationNames,
        totalDays,
        startDate: trip.startDate,
        endDate: trip.endDate,
        plannedSpots: plannedSpotIds.length,
        visitedSpots: visitedSpotIds.length,
        completionPct: plannedSpotIds.length > 0 ? Math.round((visitedSpotIds.length / plannedSpotIds.length) * 100) : null,
        distanceKm: Math.round(distanceKm * 10) / 10,
        totalSpend,
        currency: expenses[0]?.currency || 'INR',
        spendByCategory,
        topSpots: visitedSpots.slice(0, 5).map(s => ({ name: s.name, type: s.type })),
        archetype: dnaProfile?.primaryArchetype || null,
    };

    // AI story with deterministic fallback
    let story = {
        headline: `${totalDays} days in ${destinationNames.join(' & ') || 'the wild'}`,
        narrative: `${stats.travelerName} explored ${destinationNames.join(', ')} over ${totalDays} days, visiting ${stats.visitedSpots} spot${stats.visitedSpots === 1 ? '' : 's'}${distanceKm > 0 ? ` and covering roughly ${stats.distanceKm} km between them` : ''}. Another journey for the books.`,
    };
    try {
        const { content } = await callGroq([
            { role: 'system', content: 'You are Travenic, a warm backpacker travel companion. Respond ONLY with valid JSON.' },
            {
                role: 'user', content: `Write a short trip recap for sharing. Use ONLY the facts given, do not invent places or events.
Facts: ${JSON.stringify({ ...stats, spendByCategory: undefined })}
${stats.archetype ? `Traveler archetype: ${stats.archetype} — flavor the tone to match.` : ''}
Return JSON: { "headline": "catchy 4-8 word headline", "narrative": "2-3 warm sentences celebrating the trip", "funFact": "one playful observation from the numbers" }`,
            },
        ]);
        if (content?.headline && content?.narrative) {
            story = { headline: content.headline, narrative: content.narrative, funFact: content.funFact || null };
        }
    } catch (err) {
        logger.warn('Recap AI story failed, using fallback:', err.message);
    }

    const recap = { stats, story, generatedAt: new Date().toISOString() };

    await prisma.trip.update({ where: { id: tripId }, data: { recap } }).catch(() => { });
    return recap;
}

module.exports = { buildRecap };
