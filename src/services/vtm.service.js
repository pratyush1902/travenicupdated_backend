const prisma = require('../config/database');
const logger = require('../utils/logger');
const { sendVtmEmail } = require('../utils/email');
const { getVirtualGuideAdvice } = require('./ai.service');
const { getTodayForecast } = require('./weather.service');
const { getStartOfToday, syncExpiredTrips } = require('../utils/tripLifecycle');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const { getLocalClock } = require('../utils/destinationTimezone');
const { sendPushToUser } = require('./push.service');

// ─── Anti-spam policy ─────────────────────────────────────────────────────
// VTM must be loved, not muted. Every delivery passes through these gates:
// 1. Dedupe — each event has a dedupeKey; the DB unique constraint makes
//    double-sends impossible even across server restarts/instances.
// 2. Daily cap — max 6 notifications/day total; at most 3 unprompted live alerts inside that total.
// 3. Quiet hours — 22:00 to 07:00 in the destination's local time zone.
// 4. Channel policy — email only for high-value moments (brief, trip
//    start/end); block reminders are in-app only.

const POLICY = {
    dailyCap: VTM_LIVE_CONFIG.totalNotificationsPerDay || 6,
    liveAlertsDailyCap: VTM_LIVE_CONFIG.unpromptedMessagesPerDay || 3,
    quietStartMinutes: 22 * 60, // 22:00
    quietEndMinutes: 7 * 60,    // 07:00
    emailTypes: new Set(['MORNING_BRIEF', 'TRIP_START', 'TRIP_END']),
    capExemptTypes: new Set(['MORNING_BRIEF', 'TRIP_START', 'TRIP_END', 'EVENING_WRAP']),
};

function isQuietHours(now = new Date(), timeZone = null) {
    const minutes = timeZone
        ? getLocalClock(timeZone, now).minutesFromMidnight
        : now.getHours() * 60 + now.getMinutes();
    return minutes >= POLICY.quietStartMinutes || minutes < POLICY.quietEndMinutes;
}

async function todaysNotificationCount(userId, now = new Date()) {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    return prisma.notification.count({
        where: { userId, createdAt: { gte: startOfDay } },
    });
}

async function todaysLiveAlertCount(userId, now = new Date()) {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    return prisma.notification.count({
        where: {
            userId,
            createdAt: { gte: startOfDay },
            dedupeKey: { startsWith: 'live:' },
        },
    });
}

async function getEffectiveLimitsForUser(userId) {
    if (!userId || process.env.NODE_ENV === 'production' || !VTM_LIVE_CONFIG.isDemoModeEnabled()) {
        return VTM_LIVE_CONFIG.getDailyNotificationLimits({ isDemoAccount: false });
    }
    const u = await prisma.user.findUnique({
        where: { id: userId },
        select: { isDemo: true, email: true, dna: true },
    }).catch(() => null);
    const isDemoAccount = Boolean(
        u && (u.isDemo === true || String(u.email || '').toLowerCase() === 'demo@travenic.com')
    );
    const override = u?.dna?.demoConfig?.liveAlertLimit ?? null;
    return VTM_LIVE_CONFIG.getDailyNotificationLimits({
        isDemoAccount,
        demoAlertLimitOverride: override,
    });
}

/**
 * Single delivery gate for every VTM notification.
 * Returns the created notification, or null when a policy gate blocked it.
 */
async function deliver({ userId, email, tripId, type, title, body, data = {}, dedupeKey, ignoreQuietHours = false, timeZone = null, now = new Date(), sendPush = true, sendPushFn = null }) {
    try {
        if (!ignoreQuietHours && isQuietHours(now, timeZone) && !POLICY.capExemptTypes.has(type)) {
            logger.info(`[VTM] Skipped ${type} for ${userId} (quiet hours)`);
            return null;
        }

        if (!POLICY.capExemptTypes.has(type)) {
            const limits = await getEffectiveLimitsForUser(userId);
            const count = await todaysNotificationCount(userId, now);
            if (count >= limits.dailyCap) {
                logger.info(`[VTM] Skipped ${type} for ${userId} (daily cap ${limits.dailyCap} reached)`);
                return null;
            }
            if (String(dedupeKey || '').startsWith('live:')) {
                const liveCount = await todaysLiveAlertCount(userId, now);
                if (liveCount >= limits.liveAlertsDailyCap) {
                    logger.info(`[VTM] Skipped live alert for ${userId} (live daily cap ${limits.liveAlertsDailyCap} reached)`);
                    return null;
                }
            }
        }

        let notification;
        try {
            notification = await prisma.notification.create({
                data: { userId, tripId: tripId || null, type, title, body, data, dedupeKey: dedupeKey || null },
            });
        } catch (err) {
            if (err.code === 'P2002') return null; // dedupe: already sent
            throw err;
        }

        if (sendPush !== false) {
            await sendPushToUser({
                userId,
                title,
                body,
                data: {
                    ...data,
                    notificationId: notification.id,
                    tripId: tripId || null,
                    type,
                },
                sendPushFn,
            });
        }

        if (email && POLICY.emailTypes.has(type)) {
            const sent = await sendVtmEmail(email, { title, body, type });
            if (sent) {
                await prisma.notification.update({ where: { id: notification.id }, data: { emailSent: true } })
                    .catch(() => { });
            }
        }

        logger.info(`[VTM] Delivered ${type} to ${userId}: ${title}`);
        return notification;
    } catch (err) {
        logger.error('[VTM] deliver failed:', err.message);
        return null;
    }
}

// ─── Content builders ─────────────────────────────────────────────────────

const SLOT_LABELS = { MORNING: 'Morning', AFTERNOON: 'Afternoon', EVENING: 'Evening' };

function localDateStr(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

async function getTodayItinerary(tripId, dateStr) {
    return prisma.itineraryDay.findFirst({
        where: {
            tripId,
            date: { gte: new Date(`${dateStr}T00:00:00Z`), lte: new Date(`${dateStr}T23:59:59Z`) },
        },
        include: {
            destination: { select: { name: true } },
            newSlots: {
                orderBy: { slotType: 'asc' },
                include: { blocks: { orderBy: { startTime: 'asc' } } },
            },
        },
    });
}

function buildBriefBody(day, trip) {
    const lines = [];
    const destName = day.destination?.name || trip.destination?.name || '';

    for (const slot of day.newSlots || []) {
        const blocks = (slot.blocks || []).filter(b => b.title);
        if (blocks.length === 0) continue;
        const label = SLOT_LABELS[slot.slotType] || slot.slotType;
        for (const block of blocks) {
            const time = block.startTime ? ` · ${block.startTime}` : '';
            const icon = block.blockType === 'TRAVEL' ? '🚌' : block.blockType === 'ACTIVITY' ? '🎯' : '📍';
            lines.push(`${icon} ${label}${time} — ${block.title}`);
        }
    }

    if (lines.length === 0) {
        return `A free day in ${destName || 'your destination'}! No scheduled plans — perfect for wandering, resting, or discovering something unplanned.`;
    }

    return lines.join('\n');
}

/** Coordinates of the day's first located spot (for weather lookups). */
async function getDayCoordinates(day) {
    for (const slot of day.newSlots || []) {
        for (const block of slot.blocks || []) {
            if (block.spotId) {
                const spot = await prisma.travelSpot.findUnique({
                    where: { id: block.spotId },
                    select: { latitude: true, longitude: true },
                });
                if (spot?.latitude != null) return spot;
            }
        }
    }
    return null;
}

// ─── VTM cycles (invoked by scheduler or the test endpoint) ───────────────

/**
 * Morning brief: one message per ONGOING trip per day with the full day plan.
 * The flagship "loved" notification — everything in one place, once a day.
 */
async function runMorningBriefs({ force = false } = {}) {
    await syncExpiredTrips();
    const dateStr = localDateStr();
    const trips = await prisma.trip.findMany({
        where: { status: 'ONGOING', endDate: { gte: getStartOfToday() } },
        include: {
            user: { select: { id: true, email: true, fullName: true } },
            destination: { select: { name: true } },
        },
    });

    const results = [];
    for (const trip of trips) {
        if (!trip.user) continue;
        const day = await getTodayItinerary(trip.id, dateStr);
        if (!day) continue;

        const dayNumber = day.dayNumber || '';
        const destName = day.destination?.name || trip.destination?.name || 'your destination';
        const title = `Good morning! Day ${dayNumber} in ${destName}`;
        let body = buildBriefBody(day, trip);

        // Weather-aware brief: forecast at the day's first spot
        try {
            const coords = await getDayCoordinates(day);
            if (coords) {
                const forecast = await getTodayForecast(coords.latitude, coords.longitude);
                if (forecast) {
                    body = `🌤 ${forecast.condition}, ${forecast.minTempC}–${forecast.maxTempC}°C, ${forecast.rainChancePct}% rain — ${forecast.advice}\n\n${body}`;
                }
            }
        } catch (err) {
            logger.warn('Brief weather lookup failed:', err.message);
        }

        const n = await deliver({
            userId: trip.user.id,
            email: trip.user.email,
            tripId: trip.id,
            type: 'MORNING_BRIEF',
            title,
            body,
            data: { dayNumber, date: dateStr, destination: destName },
            dedupeKey: `brief:${trip.id}:${dateStr}`,
            ignoreQuietHours: force,
        });
        if (n) results.push(n);
    }
    return results;
}

/**
 * Block reminders: in-app nudge shortly before a scheduled block starts.
 * AI advice included when available; never emailed (that would be spam).
 */
async function runBlockReminders({ lookaheadMinutes = 20 } = {}) {
    await syncExpiredTrips();
    const now = new Date();
    const dateStr = localDateStr(now);
    const nowHM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const future = new Date(now.getTime() + lookaheadMinutes * 60000);
    const futureHM = `${String(future.getHours()).padStart(2, '0')}:${String(future.getMinutes()).padStart(2, '0')}`;

    const trips = await prisma.trip.findMany({
        where: { status: 'ONGOING', endDate: { gte: getStartOfToday(now) } },
        include: {
            user: { select: { id: true, email: true } },
            itineraryDays: {
                where: { date: { gte: new Date(`${dateStr}T00:00:00Z`), lte: new Date(`${dateStr}T23:59:59Z`) } },
                include: {
                    newSlots: {
                        include: {
                            blocks: {
                                where: {
                                    whatsappNotified: false,
                                    startTime: { gte: nowHM, lte: futureHM },
                                },
                            },
                        },
                    },
                },
            },
        },
    });

    const results = [];
    for (const trip of trips) {
        if (!trip.user) continue;

        for (const day of trip.itineraryDays) {
            for (const slot of day.newSlots) {
                for (const block of slot.blocks) {
                    let advice = '';
                    if (block.blockType === 'SPOT' || block.blockType === 'ACTIVITY') {
                        try {
                            const aiData = await getVirtualGuideAdvice({
                                spotName: block.title,
                                spotDescription: block.description || '',
                                travelerCount: trip.travelerCount,
                                travelStyle: trip.travelStyle,
                            });
                            if (aiData?.advice) advice = ` ${aiData.advice}`;
                            if (aiData?.packingTip) advice += ` 🎒 ${aiData.packingTip}`;
                        } catch (e) {
                            logger.warn('[VTM] AI advice unavailable for reminder:', e.message);
                        }
                    }

                    const isTravel = block.blockType === 'TRAVEL';
                    const title = isTravel
                        ? `🚌 Departure at ${block.startTime}`
                        : `${block.blockType === 'ACTIVITY' ? '🎯' : '📍'} Up next: ${block.title}`;
                    const body = isTravel
                        ? `Time to head to your next destination. Departure scheduled at ${block.startTime}. Safe travels!`
                        : `Starts at ${block.startTime}.${advice}`;

                    const n = await deliver({
                        userId: trip.user.id,
                        email: trip.user.email,
                        tripId: trip.id,
                        type: isTravel ? 'TRANSIT_ALERT' : 'BLOCK_REMINDER',
                        title,
                        body,
                        data: { blockId: block.id, blockType: block.blockType, startTime: block.startTime },
                        dedupeKey: `block:${block.id}`,
                    });

                    // Mark processed regardless of gate outcome so we never re-evaluate it
                    await prisma.block.update({ where: { id: block.id }, data: { whatsappNotified: true } })
                        .catch(() => { });
                    if (n) results.push(n);
                }
            }
        }
    }
    return results;
}

/**
 * Trip lifecycle: a warm heads-up the evening before a trip starts, and a
 * wrap-up on the final day. One message each, ever, per trip.
 */
async function runTripLifecycle({ force = false } = {}) {
    await syncExpiredTrips();
    const results = [];
    const now = new Date();

    // Trips starting tomorrow
    const tomorrowStart = new Date(now); tomorrowStart.setDate(now.getDate() + 1); tomorrowStart.setHours(0, 0, 0, 0);
    const tomorrowEnd = new Date(tomorrowStart); tomorrowEnd.setHours(23, 59, 59, 999);

    const startingTrips = await prisma.trip.findMany({
        where: { status: { in: ['PLANNED', 'CONFIRMED'] }, startDate: { gte: tomorrowStart, lte: tomorrowEnd } },
        include: { user: { select: { id: true, email: true } }, destination: { select: { name: true } } },
    });

    for (const trip of startingTrips) {
        if (!trip.user) continue;
        const n = await deliver({
            userId: trip.user.id,
            email: trip.user.email,
            tripId: trip.id,
            type: 'TRIP_START',
            title: `🎒 ${trip.destination?.name || 'Your trip'} starts tomorrow!`,
            body: `"${trip.title}" begins tomorrow. Check your itinerary, charge your power bank, and get a good night's sleep — your morning brief arrives at 7 AM each day of the trip.`,
            data: { startDate: trip.startDate },
            dedupeKey: `tripstart:${trip.id}`,
            ignoreQuietHours: force,
        });
        if (n) results.push(n);
    }

    // Trips ending today
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date(now); todayEnd.setHours(23, 59, 59, 999);

    const endingTrips = await prisma.trip.findMany({
        where: { status: 'ONGOING', endDate: { gte: todayStart, lte: todayEnd } },
        include: { user: { select: { id: true, email: true } }, destination: { select: { name: true } } },
    });

    for (const trip of endingTrips) {
        if (!trip.user) continue;
        const n = await deliver({
            userId: trip.user.id,
            email: trip.user.email,
            tripId: trip.id,
            type: 'TRIP_END',
            title: `👋 Last day of ${trip.destination?.name || 'your trip'}`,
            body: `"${trip.title}" wraps up today. Soak in the final moments! Your Trip Recap — spots visited, distance covered, and memories — is ready on your dashboard.`,
            data: { endDate: trip.endDate, recapUrl: `/dashboard/trips/${trip.id}/recap` },
            dedupeKey: `tripend:${trip.id}`,
            ignoreQuietHours: force,
        });
        if (n) results.push(n);
    }

    return results;
}

/**
 * Evening wrap (in-app only, once per day): celebrates today's progress and
 * previews tomorrow's first plan — the "day closed" moment travelers love.
 */
async function runEveningWraps({ force = false } = {}) {
    await syncExpiredTrips();
    const now = new Date();
    const dateStr = localDateStr(now);
    const trips = await prisma.trip.findMany({
        where: { status: 'ONGOING', endDate: { gte: getStartOfToday(now) } },
        include: {
            user: { select: { id: true, email: true } },
            destination: { select: { name: true } },
        },
    });

    const results = [];
    for (const trip of trips) {
        if (!trip.user) continue;
        const day = await getTodayItinerary(trip.id, dateStr);
        if (!day) continue;

        // Planned spots today vs actually visited today
        const plannedSpotIds = [];
        for (const slot of day.newSlots || []) {
            for (const block of slot.blocks || []) {
                if (block.spotId) plannedSpotIds.push(block.spotId);
            }
        }
        const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
        const visitedToday = await prisma.spotVisit.count({
            where: { userId: trip.user.id, tripId: trip.id, visitedAt: { gte: startOfDay } },
        });

        // Budget nudge: compare logged expenses against the trip budget
        let budgetNote = '';
        if (trip.totalBudget > 0) {
            const agg = await prisma.expense.aggregate({ where: { tripId: trip.id }, _sum: { amount: true } });
            const spent = agg._sum.amount || 0;
            if (spent > trip.totalBudget) {
                budgetNote = ` 💸 Heads up: you've logged ₹${Math.round(spent).toLocaleString('en-IN')} — ₹${Math.round(spent - trip.totalBudget).toLocaleString('en-IN')} over your ₹${Math.round(trip.totalBudget).toLocaleString('en-IN')} budget.`;
            } else if (spent > trip.totalBudget * 0.8) {
                budgetNote = ` 💰 Budget check: ₹${Math.round(spent).toLocaleString('en-IN')} of ₹${Math.round(trip.totalBudget).toLocaleString('en-IN')} used (${Math.round((spent / trip.totalBudget) * 100)}%).`;
            }
        }

        // Tomorrow's opener
        const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
        const tomorrowDay = await getTodayItinerary(trip.id, localDateStr(tomorrow));
        const tomorrowFirst = tomorrowDay?.newSlots?.flatMap(s => s.blocks || []).find(b => b.title);

        const progress = plannedSpotIds.length > 0
            ? `You explored ${visitedToday} of ${plannedSpotIds.length} planned spots today${visitedToday >= plannedSpotIds.length ? ' — a perfect day! 🎉' : '.'}`
            : `Day ${day.dayNumber} in ${trip.destination?.name || 'your destination'} is a wrap.`;
        const preview = tomorrowFirst
            ? ` Tomorrow starts with ${tomorrowFirst.title}${tomorrowFirst.startTime ? ` at ${tomorrowFirst.startTime}` : ''} — rest up!`
            : ' Rest up for tomorrow!';

        const n = await deliver({
            userId: trip.user.id,
            email: trip.user.email,
            tripId: trip.id,
            type: 'EVENING_WRAP',
            title: `🌙 Day ${day.dayNumber} wrapped`,
            body: `${progress}${budgetNote}${preview}`,
            data: { dayNumber: day.dayNumber, visitedToday, planned: plannedSpotIds.length },
            dedupeKey: `wrap:${trip.id}:${dateStr}`,
            ignoreQuietHours: force,
        });
        if (n) results.push(n);
    }
    return results;
}

/**
 * Booking-aware alerts: reminds about imminent departures/check-ins from
 * imported ExternalBookings. Reuses TRANSIT_ALERT + dedupe (one per booking).
 */
async function runBookingAlerts({ lookaheadMinutes = 180 } = {}) {
    const now = new Date();
    const horizon = new Date(now.getTime() + lookaheadMinutes * 60000);

    const bookings = await prisma.externalBooking.findMany({
        where: {
            status: 'CONFIRMED',
            OR: [
                { departureTime: { gte: now, lte: horizon } },
                { checkIn: { gte: now, lte: horizon } },
            ],
        },
        include: { trip: { include: { user: { select: { id: true, email: true } } } } },
    });

    const ICONS = { FLIGHT: '✈️', TRAIN: '🚆', BUS: '🚌', CAB: '🚕', FERRY: '⛴️', HOTEL: '🏨', HOSTEL: '🏨', EXPERIENCE: '🎟️', OTHER: '📌' };
    const results = [];

    for (const b of bookings) {
        const user = b.trip?.user;
        if (!user || ['CANCELLED', 'COMPLETED'].includes(b.trip.status)) continue;

        const isStay = !b.departureTime && b.checkIn;
        const when = b.departureTime || b.checkIn;
        const timeStr = new Date(when).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
        const route = b.fromLocation && b.toLocation ? ` (${b.fromLocation} → ${b.toLocation})` : '';
        const conf = b.confirmationNo ? ` Confirmation: ${b.confirmationNo}.` : '';

        const n = await deliver({
            userId: user.id,
            email: user.email,
            tripId: b.tripId,
            type: 'TRANSIT_ALERT',
            title: `${ICONS[b.type] || '📌'} ${isStay ? 'Check-in' : 'Departure'} coming up`,
            body: isStay
                ? `${b.title} check-in opens at ${timeStr}.${conf}`
                : `${b.title}${route} departs at ${timeStr}.${conf} Leave with buffer for traffic.`,
            data: { bookingId: b.id, bookingType: b.type, at: when },
            dedupeKey: `extbooking:${b.id}`,
            ignoreQuietHours: true, // an early-morning flight must never be silenced
        });
        if (n) results.push(n);
    }
    return results;
}

/**
 * Run every VTM cycle at once for a specific user (test/demo endpoint).
 * force=true bypasses quiet hours but NEVER dedupe or the daily cap logic
 * for repeated block sends — repeat runs stay silent, proving anti-spam.
 */
async function runAllForUser(userId) {
    const briefs = await runMorningBriefs({ force: true });
    const reminders = await runBlockReminders({ lookaheadMinutes: 20 });
    const lifecycle = await runTripLifecycle({ force: true });
    const wraps = await runEveningWraps({ force: true });
    const bookingAlerts = await runBookingAlerts({ lookaheadMinutes: 360 });
    const mine = [...briefs, ...reminders, ...lifecycle, ...wraps, ...bookingAlerts].filter(n => n.userId === userId);
    return mine;
}

module.exports = {
    deliver,
    runMorningBriefs,
    runBlockReminders,
    runTripLifecycle,
    runEveningWraps,
    runBookingAlerts,
    runAllForUser,
    isQuietHours,
    todaysNotificationCount,
    todaysLiveAlertCount,
    getEffectiveLimitsForUser,
    POLICY,
};
