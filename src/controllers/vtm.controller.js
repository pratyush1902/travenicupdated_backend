const prisma = require('../config/database');
const logger = require('../utils/logger');
const { callGroq } = require('../services/ai.service');
const { getTodayForecast } = require('../services/weather.service');
const { isSpotClosedOn } = require('../services/itineraryPostProcess');
const { validateAndSanitizeDay } = require('../services/aiValidation');
const { getStartOfToday, syncExpiredTrips } = require('../utils/tripLifecycle');
const { checkTripFeatureAccess } = require('../services/entitlement.service');
const { validateLocationPayload, upsertTripLiveLocation, getConsentStatus } = require('../services/location.service');
const { trackEvent } = require('../services/analytics.service');
const { redactCoordinateStrings, sanitizeErrorMessage } = require('../utils/redactCoordinates');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const {
    shouldHandleAsNearbySearch,
    parseNearbyIntentDeterministic,
    runSharedNearbyChat,
} = require('../services/nearbySearch.service');

function nowHM() {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function localDateStr(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * Everything the travel manager knows about the traveler right now:
 * active trip, today's plan with visited status, next block, weather, DNA, and destination database spots.
 */
async function buildVtmContext(userId, preferredTripId = null) {
    await syncExpiredTrips({ userId });
    const todayStart = getStartOfToday();

    const accessFilter = {
        ...VTM_LIVE_CONFIG.getDemoFilter(),
        OR: [{ userId }, { members: { some: { userId } } }],
    };

    let trip = null;
    if (preferredTripId) {
        trip = await prisma.trip.findFirst({
            where: {
                id: preferredTripId,
                ...accessFilter,
            },
            include: {
                destination: { select: { id: true, name: true, description: true, hubInfo: true } },
                destinations: { include: { destination: { select: { id: true, name: true } } } },
            },
        });
    }

    // 1. Find trip: prioritize non-expired ONGOING, fallback to non-expired planned/confirmed/draft
    if (!trip) {
        trip = await prisma.trip.findFirst({
            where: { ...accessFilter, status: 'ONGOING', endDate: { gte: todayStart } },
            include: {
                destination: { select: { id: true, name: true, description: true, hubInfo: true } },
                destinations: { include: { destination: { select: { id: true, name: true } } } },
            },
        });
    }

    if (!trip) {
        trip = await prisma.trip.findFirst({
            where: {
                ...accessFilter,
                status: { in: ['PLANNED', 'CONFIRMED', 'DRAFT', 'ONGOING'] },
                endDate: { gte: todayStart },
            },
            orderBy: { updatedAt: 'desc' },
            include: {
                destination: { select: { id: true, name: true, description: true, hubInfo: true } },
                destinations: { include: { destination: { select: { id: true, name: true } } } },
            },
        });
    }

    if (!trip) return null;

    const dateStr = localDateStr();
    
    // Check for itineraryDay matching today
    let day = await prisma.itineraryDay.findFirst({
        where: {
            tripId: trip.id,
            date: { gte: new Date(`${dateStr}T00:00:00Z`), lte: new Date(`${dateStr}T23:59:59Z`) },
        },
        include: {
            destination: { select: { id: true, name: true } },
            newSlots: {
                orderBy: { slotType: 'asc' },
                include: {
                    blocks: {
                        orderBy: { startTime: 'asc' },
                        include: { spot: true }
                    }
                },
            },
        },
    });

    // Check for tripDay matching today if no itineraryDay
    let tripDay = null;
    if (!day) {
        tripDay = await prisma.tripDay.findFirst({
            where: {
                tripId: trip.id,
                date: { gte: new Date(`${dateStr}T00:00:00Z`), lte: new Date(`${dateStr}T23:59:59Z`) },
            },
            include: {
                itineraryItems: {
                    orderBy: { orderIndex: 'asc' },
                    include: { travelSpot: true, activity: true }
                }
            }
        });
    }

    // Fallback: If neither matches today's exact date, select Day 1
    if (!day && !tripDay) {
        day = await prisma.itineraryDay.findFirst({
            where: { tripId: trip.id },
            orderBy: { dayNumber: 'asc' },
            include: {
                destination: { select: { id: true, name: true } },
                newSlots: {
                    orderBy: { slotType: 'asc' },
                    include: {
                        blocks: {
                            orderBy: { startTime: 'asc' },
                            include: { spot: true }
                        }
                    },
                },
            },
        });

        if (!day) {
            tripDay = await prisma.tripDay.findFirst({
                where: { tripId: trip.id },
                orderBy: { dayNumber: 'asc' },
                include: {
                    itineraryItems: {
                        orderBy: { orderIndex: 'asc' },
                        include: { travelSpot: true, activity: true }
                    }
                }
            });
        }
    }

    const visitedToday = (day || tripDay)
        ? await prisma.spotVisit.findMany({
            where: { userId, tripId: trip.id },
            select: { spotId: true },
        })
        : [];
    const visitedIds = new Set(visitedToday.map(v => v.spotId));

    const blocks = [];
    if (day && day.newSlots && day.newSlots.length > 0) {
        for (const slot of day.newSlots) {
            for (const b of slot.blocks || []) {
                if (!b.title) continue;
                blocks.push({
                    id: b.id,
                    title: b.title,
                    type: b.blockType,
                    startTime: b.startTime,
                    endTime: b.endTime,
                    slot: slot.slotType,
                    spotId: b.spotId,
                    visited: b.spotId ? visitedIds.has(b.spotId) : false,
                    description: b.description,
                    travelTips: b.spot?.travelTips,
                    entryFee: b.spot?.entryFee,
                    openingTime: b.spot?.openingTime,
                    closingTime: b.spot?.closingTime,
                });
            }
        }
    }

    // Fallback: If blocks are still empty, populate from tripDay
    if (blocks.length === 0) {
        if (!tripDay) {
            tripDay = await prisma.tripDay.findFirst({
                where: {
                    tripId: trip.id,
                    dayNumber: day?.dayNumber || 1,
                },
                include: {
                    itineraryItems: {
                        orderBy: { orderIndex: 'asc' },
                        include: { travelSpot: true, activity: true }
                    }
                }
            });
        }

        if (tripDay && tripDay.itineraryItems && tripDay.itineraryItems.length > 0) {
            for (const item of tripDay.itineraryItems) {
                const spot = item.travelSpot;
                blocks.push({
                    id: item.id,
                    title: spot?.name || item.activity?.name || 'Stop',
                    type: spot?.type || (item.activityId ? 'ACTIVITY' : 'SPOT'),
                    startTime: item.startTime,
                    endTime: item.endTime,
                    slot: 'DAY',
                    spotId: spot?.id || null,
                    visited: spot?.id ? visitedIds.has(spot.id) : false,
                    description: item.notes || spot?.description,
                    travelTips: spot?.travelTips,
                    entryFee: spot?.entryFee,
                    openingTime: spot?.openingTime,
                    closingTime: spot?.closingTime,
                });
            }
        }
    }

    const current = nowHM();
    const nextBlock = blocks.find(b => b.startTime && b.startTime >= current && !b.visited) || null;

    // Weather at the first located spot
    let weather = null;
    const firstSpotId = blocks.find(b => b.spotId)?.spotId;
    if (firstSpotId) {
        const spot = await prisma.travelSpot.findUnique({ where: { id: firstSpotId }, select: { latitude: true, longitude: true } });
        if (spot) weather = await getTodayForecast(spot.latitude, spot.longitude);
    }

    const dna = await prisma.travelerDNAProfile.findFirst({
        where: { userId, isCurrent: true },
        select: { primaryArchetype: true, secondaryArchetype: true },
    });

    const destinationId = day?.destination?.id || trip.destination?.id || trip.destinations?.[0]?.destinationId;
    const destinationName = day?.destination?.name || trip.destination?.name || trip.destinations?.[0]?.destination?.name || 'Your Destination';
    const dayNumber = day?.dayNumber || tripDay?.dayNumber || 1;

    // Fetch database candidate spots in this destination (attractions, restaurants, markets, viewpoints)
    const candidateSpots = destinationId
        ? await prisma.travelSpot.findMany({
            where: { destinationId, ...VTM_LIVE_CONFIG.getDemoFilter() },
            select: {
                id: true,
                name: true,
                type: true,
                aiSummary: true,
                travelTips: true,
                moneySavingTip: true,
                scamWarning: true,
                localTransportInfo: true,
                entryFee: true,
                tags: true,
                openingTime: true,
                closingTime: true,
                bestMonths: true,
            },
            take: 20,
            orderBy: { priorityScore: 'desc' },
        })
        : [];

    return {
        trip,
        day,
        tripDay,
        destinationId,
        destinationName,
        destinationHubInfo: trip.destination?.hubInfo,
        destinationDescription: trip.destination?.description,
        dayNumber,
        blocks,
        candidateSpots,
        nextBlock,
        currentTime: current,
        weather,
        archetype: dna?.primaryArchetype || null,
        secondaryArchetype: dna?.secondaryArchetype || null,
    };
}

function formatPlanLines(blocks) {
    return blocks.map(b => {
        const icon = b.type === 'TRAVEL' ? '🚌' : b.type === 'ACTIVITY' ? '🎯' : '📍';
        const fee = b.entryFee ? ` (Entry: ₹${b.entryFee})` : '';
        return `${icon} ${b.startTime || '—'} **${b.title}**${b.visited ? ' ✓ (visited)' : ''}${fee}`;
    }).join('\n');
}

function extractFallbackStops(ctx) {
    if (!ctx?.blocks?.length) return [];
    const seen = new Set();
    const stops = [];
    for (const b of ctx.blocks) {
        if (b.type === 'TRAVEL' || b.type === 'FREE_TIME') continue;
        const key = b.spotId || b.id || b.title;
        if (seen.has(key)) continue;
        seen.add(key);
        stops.push({
            id: b.id,
            spotId: b.spotId || null,
            title: b.title,
            type: b.type,
            startTime: b.startTime || null,
            endTime: b.endTime || null,
            slot: b.slot || null,
            visited: Boolean(b.visited),
        });
    }
    return stops;
}

function isSimpleNextStopQuery(lower) {
    const text = String(lower || '').toLowerCase();
    // Do not hijack nearby-search questions in English, Hindi, or Hinglish (e.g. "food near my next stop", "agla stop ke paas khana")
    const nearbyOrCategoryRegex = /(\bnear(?:by)?\b|\baround\b|\bclosest\b|\bfood\b|\beat\b|\bcafe\b|\brestaurant\b|\bdinner\b|\blunch\b|\bbreakfast\b|\bsnacks?\b|\btea\b|\bchai\b|\bcoffee\b|\batm\b|\bfuel\b|\bpetrol\b|\bdiesel\b|\btoilet\b|\bwashroom\b|\brestroom\b|\bpharmacy\b|\bchemist\b|\bhospital\b|\bclinic\b|\bdoctor\b|\bhotel\b|\bstay\b|\bkhana\b|\bkhane\b|\bkhaana\b|\bnashta\b|\bpaani\b|\bpani\b|\bdawai\b|\bdavai\b|\bdawa\b|\baspatal\b|\bilaj\b|\bke\s+paas\b|\bke\s+pass\b|\bpaas\s+mein?\b|\baas\s*paas\b|\baaspaas\b|\bnazdeek\b|\bnazdik\b|\bkareeb\b|के\s*पास|आस\s*पास|आसपास|नजदीक|नज़दीक|करीब|क़रीब|खाना|खाने|नाश्ता|चाय|कॉफी|दवाई|दवा|मेडिकल|अस्पताल|डॉक्टर|पेट्रोल|डीजल|एटीएम|टॉयलेट|वॉशरूम|बाथरूम|होटल)/i;
    if (nearbyOrCategoryRegex.test(text)) {
        return false;
    }
    return /(what'?s next|what is next|next stop|now what|where.*now|up next|agla stop|agle stop|aage kya|ab kaha|अगला\s*स्टॉप|अगले\s*स्टॉप|आगे\s*कहाँ|आगे\s*क्या)/i.test(text);
}

function buildVtmGroqMessages({ ctx, message, history = [], currentAreaLabel = null, locationMeta = { status: 'unavailable' } }) {
    const systemPrompt = `You are the Travenic Travel Manager (VTM) — the traveler's personal on-trip digital concierge and assistant. Warm, street-smart, concise, and highly practical.
You have access to the traveler's real live trip itinerary, today's schedule, weather forecast, traveler DNA archetype, and the verified database of destination spots, local food tips, and culture.
GUIDELINES:
1. STRICT DATABASE GROUNDING: Stick 100% to the provided trip itinerary, today's schedule, and verified database spots. Never invent unverified attractions, fake homestays, or services not in Travenic's database.
2. ZERO THIRD-PARTY PLATFORMS: NEVER mention, cite, or recommend external competitor booking websites or apps (e.g., Zoomcar, Royal Brothers, MakeMyTrip, Drivezy, Goibibo, Booking.com, Agoda, Ola, Uber, Airbnb, etc.).
3. TRAVENIC NATIVE MARKETPLACE: All vehicle rentals (bikes & cabs), stays, and activities are booked directly on Travenic Marketplace. If the traveler asks about transport or rentals, inform them they can book right inside Travenic.
4. Prioritize today's schedule and real itinerary stops when answering questions about plans, times, or what to do next.
5. When asked for food, dinner, cafes, markets, offbeat spots, or things to do, recommend real spots from the provided destination database or authentic local staples of that destination.
6. Provide practical, street-smart advice (timings, dress codes, scam warnings, transit tips).
7. Reply in the user's language, including Hindi, English, or Hinglish.
8. Format your answer with clean Markdown (bolding, bullet points). Keep it engaging, direct, and actionable.
Respond ONLY with JSON: { "answer": "your markdown reply" }`;

    const userContent = redactCoordinateStrings(`Trip Context:
${JSON.stringify({
    destination: ctx.destinationName,
    destinationInfo: ctx.destinationDescription,
    hubInfo: ctx.destinationHubInfo,
    dayNumber: ctx.dayNumber,
    currentTime: ctx.currentTime,
    travelerAreaLabel: currentAreaLabel,
    locationAvailability: locationMeta?.status || 'unavailable',
    todaysPlan: ctx.blocks,
    nextBlock: ctx.nextBlock,
    weather: ctx.weather,
    travelerArchetype: ctx.archetype,
    candidateSpotsInDestination: ctx.candidateSpots,
}, null, 2)}

Conversation History:
${(Array.isArray(history) ? history : []).map(h => `${h.sender === 'user' ? 'Traveler' : 'Travel Manager'}: ${h.text}`).join('\n')}

Traveler: ${message}`);

    return [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
    ];
}

// ─── POST /vtm/chat ───────────────────────────────────────────────────────

async function chat(req, res) {
    try {
        const userId = req.user.userId;
        const message = String(req.body?.message || '').trim().slice(0, 500);
        const history = Array.isArray(req.body?.history) ? req.body.history.slice(-6) : [];
        const preferredTripId = req.body?.tripId ? String(req.body.tripId) : null;
        const incomingLocation = req.body?.location || null;
        const fallbackStopId = req.body?.fallbackStopId ? String(req.body.fallbackStopId) : null;
        const fallbackAreaName = req.body?.fallbackAreaName ? String(req.body.fallbackAreaName).trim().slice(0, 120) : null;
        const areaConfirmed = Boolean(req.body?.areaConfirmed);
        const clientPlatform = req.body?.clientPlatform || req.headers?.['x-travenic-client'] || null;

        if (!message) return res.status(400).json({ error: 'message is required.' });

        // Validate location coordinates before anything else; never log raw coordinates
        let locationMeta = { status: 'unavailable' };
        if (incomingLocation !== null && incomingLocation !== undefined) {
            const validation = validateLocationPayload(incomingLocation);
            if (!validation.valid) {
                return res.status(400).json({ error: sanitizeErrorMessage(validation.error), code: 'INVALID_LOCATION' });
            }
            locationMeta = {
                status: validation.isStale ? 'stale' : 'available',
                isStale: validation.isStale,
                needsAreaConfirmation: validation.needsAreaConfirmation,
                accuracy: validation.coords.accuracy,
            };
        }

        const ctx = await buildVtmContext(userId, preferredTripId);
        const fallbackStops = ctx ? extractFallbackStops(ctx) : [];
        const lower = message.toLowerCase();
        const isNextStopShortcut = isSimpleNextStopQuery(lower);
        const nearbyIntentHint = !isNextStopShortcut && shouldHandleAsNearbySearch(message)
            ? parseNearbyIntentDeterministic(message)
            : null;
        const isNearbyQuestion = Boolean(nearbyIntentHint);

        // If accuracy > 500m (or unknown) for current_location, and user hasn't confirmed area or chosen a fallback stop, ask to confirm
        if (
            incomingLocation &&
            locationMeta.needsAreaConfirmation &&
            !areaConfirmed &&
            !fallbackStopId &&
            !fallbackAreaName &&
            nearbyIntentHint?.anchor !== 'named_place'
        ) {
            const accText = locationMeta.accuracy != null ? `(~${Math.round(locationMeta.accuracy)} m)` : '';
            return res.status(200).json({
                answer: `Your GPS accuracy is low ${accText}, so I want to be sure I'm looking in the right neighborhood. Please confirm your area or pick where you are from today's stops.`,
                source: 'vtm_location_confirm',
                needsAreaConfirmation: true,
                accuracy: locationMeta.accuracy,
                fallbackStops,
            });
        }

        // Resolve human-readable location context for AI (NEVER pass raw lat/lng to Groq)
        let currentAreaLabel = null;
        if (fallbackStopId && ctx) {
            const matchedStop = fallbackStops.find(
                (s) => s.spotId === fallbackStopId || s.id === fallbackStopId
            );
            if (matchedStop) {
                currentAreaLabel = matchedStop.title;
                locationMeta = { ...locationMeta, status: 'fallback_stop', areaLabel: currentAreaLabel };
                await trackEvent({
                    userId,
                    tripId: ctx.trip?.id || null,
                    eventType: 'location_fallback_used',
                    metadata: { mode: 'stop' },
                });
            }
        } else if (fallbackAreaName) {
            currentAreaLabel = fallbackAreaName;
            locationMeta = { ...locationMeta, status: 'fallback_area', areaLabel: currentAreaLabel };
            await trackEvent({
                userId,
                tripId: ctx?.trip?.id || null,
                eventType: 'location_fallback_used',
                metadata: { mode: 'area' },
            });
        }

        // Nearby Search (FREE users allowed, works even with NO active trip)
        if (isNearbyQuestion && VTM_LIVE_CONFIG.freeNearbySearchEnabled) {
            // Mobile-only consented storage if an active owned trip exists
            if (
                ctx?.trip &&
                clientPlatform === 'mobile' &&
                incomingLocation &&
                (!locationMeta.needsAreaConfirmation || areaConfirmed)
            ) {
                const consent = await getConsentStatus(userId);
                if (consent?.granted) {
                    await upsertTripLiveLocation({
                        userId,
                        tripId: ctx.trip.id,
                        lat: incomingLocation.lat,
                        lng: incomingLocation.lng,
                        accuracy: incomingLocation.accuracy,
                        timestamp: incomingLocation.timestamp,
                        areaConfirmed,
                        clientPlatform: 'mobile',
                    }).catch(() => {});
                }
            }

            const nearbyOut = await runSharedNearbyChat({
                message,
                history,
                userId,
                tripId: ctx?.trip?.id || preferredTripId,
                ctx,
                incomingLocation,
                fallbackStopId,
                fallbackAreaName,
                clientPlatform,
                chatSource: 'vtm',
            });

            if (nearbyOut.ok === false) {
                return res.status(nearbyOut.status || 400).json({
                    error: nearbyOut.error,
                    code: nearbyOut.code || 'INVALID_LOCATION',
                });
            }

            return res.status(200).json({
                answer: nearbyOut.answer,
                source: nearbyOut.source,
                cards: nearbyOut.cards || [],
                searchMeta: nearbyOut.searchMeta || null,
                limitReached: Boolean(nearbyOut.limitReached),
                needsLocationAction: Boolean(nearbyOut.needsLocationAction),
                locationStatus: nearbyOut.locationStatus || null,
                fallbackStops,
                locationMeta,
            });
        }

        if (!ctx) {
            return res.status(200).json({
                answer: currentAreaLabel
                    ? `Got it — I have noted your area as **${currentAreaLabel}**. Ask me for nearby food, hospitals, ATMs, fuel, or spots anytime, or create a trip for full daily planning!`
                    : "You don't have an active or planned trip right now. You can still ask me for nearby food, ATMs, pharmacies, hospitals, or spots anytime!",
                source: 'vtm',
                locationMeta,
            });
        }

        const featureGate = await checkTripFeatureAccess(userId, ctx.trip.id, 'Live Travel Manager (VTM)');
        if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

        // Store latest live location ONLY after access check passes, from mobile app, when consented, accurate (or confirmed), and trip owner.
        // Browser location is strictly one-time and is NEVER stored in TripLiveLocation.
        if (
            clientPlatform === 'mobile' &&
            incomingLocation &&
            (!locationMeta.needsAreaConfirmation || areaConfirmed)
        ) {
            const consent = await getConsentStatus(userId);
            if (consent?.granted) {
                await upsertTripLiveLocation({
                    userId,
                    tripId: ctx.trip.id,
                    lat: incomingLocation.lat,
                    lng: incomingLocation.lng,
                    accuracy: incomingLocation.accuracy,
                    timestamp: incomingLocation.timestamp,
                    areaConfirmed,
                    clientPlatform: 'mobile',
                }).catch(() => {});
            }
        }

        // Deterministic intents — instant, zero-token answers from real data
        if (isNextStopShortcut) {
            const nextOne = ctx.nextBlock || (ctx.blocks.length ? (ctx.blocks.find(b => !b.visited) || ctx.blocks[0]) : null);
            return res.status(200).json({
                answer: nextOne
                    ? `Up next: **${nextOne.title}**${nextOne.startTime ? ` at ${nextOne.startTime}` : ''}. It's ${ctx.currentTime} now — you're on schedule!`
                    : `Nothing else scheduled right now. ${ctx.blocks.length ? 'Enjoy the rest of your day!' : 'The day is yours to explore!'}`,
                source: 'vtm',
                locationMeta,
            });
        }
        if (/today'?s (plan|schedule)|what.*(today|whole day|full schedule|plan)|day plan|itinerary today/.test(lower)) {
            const plan = ctx.blocks.length ? formatPlanLines(ctx.blocks) : 'Nothing scheduled — a free day to explore!';
            return res.status(200).json({
                answer: `Day ${ctx.dayNumber} in ${ctx.destinationName}:\n${plan}${ctx.weather ? `\n\n🌤 ${ctx.weather.condition}, ${ctx.weather.minTempC}–${ctx.weather.maxTempC}°C. ${ctx.weather.advice}` : ''}`,
                source: 'vtm',
                locationMeta,
            });
        }
        if (/weather|rain|baarish|temperature/.test(lower) && ctx.weather) {
            return res.status(200).json({
                answer: `Today in ${ctx.destinationName}: ${ctx.weather.condition}, ${ctx.weather.minTempC}–${ctx.weather.maxTempC}°C, ${ctx.weather.rainChancePct}% chance of rain. ${ctx.weather.advice}`,
                source: 'vtm',
                locationMeta,
            });
        }

        // Grounded AI answer for everything else
        const groqMessages = buildVtmGroqMessages({
            ctx,
            message,
            history,
            currentAreaLabel,
            locationMeta,
        });

        try {
            const { content } = await callGroq(groqMessages, { userId, params: { promptType: 'vtm_chat' } });

            const finalAnswer = typeof content === 'object' ? (content?.answer || content?.text || content?.response) : content;
            return res.status(200).json({
                answer: finalAnswer || "I'm right here with your trip plan! Ask me about your upcoming stops, best local food, weather, or what to do next.",
                source: 'vtm',
                locationMeta,
            });
        } catch (groqErr) {
            logger.warn('VTM Groq call failed, providing grounded fallback:', sanitizeErrorMessage(groqErr));
            const planSummary = ctx.blocks.length ? ctx.blocks.map(b => `${b.startTime || '—'} ${b.title}`).join(', ') : 'Free day';
            return res.status(200).json({
                answer: `Here is your schedule for Day ${ctx.dayNumber} in **${ctx.destinationName}**:\n${planSummary}\n\nAsk me about any stop, timings, or if you'd like to adjust your plan!`,
                source: 'vtm_db_fallback',
                locationMeta,
            });
        }
    } catch (error) {
        logger.error('vtm chat error:', sanitizeErrorMessage(error));
        return res.status(500).json({ error: 'Your travel manager is unavailable right now. Please try again.' });
    }
}

// ─── POST /vtm/replan-day ─────────────────────────────────────────────────

const REPLAN_REASONS = {
    running_late: 'The traveler is running behind schedule.',
    weather: 'The weather has turned bad (rain/storm) — prefer indoor or covered spots.',
    tired: 'The traveler is tired — prefer a lighter, low-effort rest of the day.',
    custom: '',
};

async function replanDay(req, res) {
    try {
        const userId = req.user.userId;
        const reason = REPLAN_REASONS[req.body?.reason] !== undefined ? req.body.reason : 'custom';
        const note = String(req.body?.note || '').slice(0, 300);

        const ctx = await buildVtmContext(userId);
        if (!ctx || (!ctx.day && !ctx.tripDay)) {
            return res.status(404).json({ error: 'No active trip with a plan for today.' });
        }

        const featureGate = await checkTripFeatureAccess(userId, ctx.trip.id, 'Live Day Replanning');
        if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

        // Remaining plan: unvisited blocks from now onward (plus currently running)
        const remaining = ctx.blocks.filter(b => !b.visited && (!b.startTime || b.endTime >= ctx.currentTime));
        const visitedTitles = ctx.blocks.filter(b => b.visited).map(b => b.title);

        // Candidate pool: today's remaining spots + open alternatives nearby
        const today = new Date();
        const alternatives = await prisma.travelSpot.findMany({
            where: {
                destinationId: ctx.destinationId,
                ...VTM_LIVE_CONFIG.getDemoFilter(),
                id: { notIn: ctx.blocks.map(b => b.spotId).filter(Boolean) },
            },
            select: {
                id: true, name: true, type: true, latitude: true, longitude: true,
                visitDurationMinutes: true, openingTime: true, closingTime: true,
                closedDays: true, physicalEffort: true, reviewScore: true, aiSummary: true,
            },
            orderBy: { reviewScore: 'desc' },
            take: 10,
        });
        const openAlternatives = alternatives.filter(s =>
            !isSpotClosedOn(s, today) &&
            (!s.closingTime || s.closingTime > ctx.currentTime)
        );

        const remainingSpotIds = remaining.map(b => b.spotId).filter(Boolean);
        const remainingSpots = remainingSpotIds.length
            ? await prisma.travelSpot.findMany({
                where: { id: { in: remainingSpotIds } },
                select: { id: true, name: true, type: true, latitude: true, longitude: true, visitDurationMinutes: true, openingTime: true, closingTime: true, physicalEffort: true },
            })
            : [];
        const candidates = [...remainingSpots, ...openAlternatives];

        const prompt = `It is ${ctx.currentTime} on Day ${ctx.dayNumber} of a trip in ${ctx.destinationName}.
Situation: ${REPLAN_REASONS[reason]} ${note ? `Traveler says: "${note}"` : ''}
${ctx.weather ? `Weather: ${ctx.weather.condition}, ${ctx.weather.rainChancePct}% rain chance.` : ''}
Already visited today: ${visitedTitles.join(', ') || 'nothing yet'}.

Original remaining plan:
${remaining.map(b => `- ${b.startTime || '?'} ${b.title}`).join('\n') || '- (nothing scheduled)'}

Available spots to build the revised plan from (use ONLY these, exact names):
${candidates.map(s => `- "${s.name}" [${s.type}] | ${s.visitDurationMinutes || 60}min | Effort ${s.physicalEffort || 5}/10${s.openingTime ? ` | Opens ${s.openingTime}` : ''}${s.closingTime ? ` | Closes ${s.closingTime}` : ''}`).join('\n')}

Replan ONLY the rest of today starting from ${ctx.currentTime}. Fewer spots is fine — realism over completeness. Keep spots the traveler can realistically reach and enjoy given the situation.
Respond ONLY with JSON:
{
  "summary": "1-2 warm sentences explaining the revised plan",
  "day": ${ctx.dayNumber},
  "slots": {
    "morning": [],
    "afternoon": [{ "spot": "Exact Name", "startTime": "14:30", "reasonIncluded": "why now" }],
    "evening": [{ "spot": "Exact Name", "startTime": "18:00", "reasonIncluded": "why" }]
  }
}`;

        const { content } = await callGroq([
            { role: 'system', content: 'You are Travenic Travel Manager, an expert at adapting travel plans in real time. Respond ONLY with valid JSON.' },
            { role: 'user', content: prompt },
        ]);

        // Ground the revised plan against the candidate pool
        const sanitized = validateAndSanitizeDay(
            { day: ctx.dayNumber, theme: 'Revised plan', slots: content?.slots || {} },
            candidates,
            ctx.dayNumber,
            'replan'
        );

        // Attach spot ids so the plan can be applied to the real itinerary
        const byName = new Map(candidates.map(s => [s.name, s]));
        for (const slot of Object.keys(sanitized.slots)) {
            sanitized.slots[slot] = (sanitized.slots[slot] || []).map(item => {
                const spot = byName.get(item.spot);
                return {
                    ...item,
                    spotId: spot?.id || null,
                    visitDurationMinutes: spot?.visitDurationMinutes || 60,
                };
            });
        }

        return res.status(200).json({
            summary: content?.summary || 'Here is your revised plan for the rest of the day.',
            currentTime: ctx.currentTime,
            reason,
            revisedPlan: sanitized.slots,
            note: 'Tap "Apply this plan" to update today\'s itinerary, or keep it as a suggestion.',
        });
    } catch (error) {
        logger.error('vtm replanDay error:', error);
        return res.status(500).json({ error: 'Could not replan right now. Please try again.' });
    }
}

// ─── POST /vtm/replan-day/apply ──────────────────────────────────────

const SLOT_TYPE_MAP = { morning: 'MORNING', afternoon: 'AFTERNOON', evening: 'EVENING' };

function addMinutesHM(hm, minutes) {
    const [h, m] = hm.split(':').map(Number);
    const total = h * 60 + m + minutes;
    return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * Apply a replan to today's real itinerary: keeps visited/past blocks,
 * replaces everything still ahead with the revised plan. Transactional —
 * a failure leaves the original itinerary untouched.
 */
async function applyReplan(req, res) {
    try {
        const userId = req.user.userId;
        const revisedPlan = req.body?.revisedPlan;
        if (!revisedPlan || typeof revisedPlan !== 'object') {
            return res.status(400).json({ error: 'revisedPlan is required.' });
        }

        const ctx = await buildVtmContext(userId);
        if (!ctx || (!ctx.day && !ctx.tripDay)) {
            return res.status(404).json({ error: 'No active trip with a plan for today.' });
        }

        const featureGate = await checkTripFeatureAccess(userId, ctx.trip.id, 'Live Day Replanning');
        if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

        if (!ctx.day && ctx.tripDay) {
            ctx.day = await prisma.itineraryDay.create({
                data: {
                    tripId: ctx.trip.id,
                    dayNumber: ctx.tripDay.dayNumber,
                    date: ctx.tripDay.date,
                    destinationId: ctx.destinationId,
                    newSlots: {
                        create: [
                            { slotType: 'MORNING', position: 0 },
                            { slotType: 'AFTERNOON', position: 1 },
                            { slotType: 'EVENING', position: 2 },
                        ]
                    }
                },
                include: {
                    newSlots: {
                        include: { blocks: true }
                    }
                }
            });
        }

        // Server-side re-validation: every spot must exist in this destination
        const spotIds = [];
        for (const items of Object.values(revisedPlan)) {
            for (const item of items || []) {
                if (item?.spotId) spotIds.push(item.spotId);
            }
        }
        const validSpots = spotIds.length
            ? await prisma.travelSpot.findMany({
                where: { id: { in: spotIds }, destinationId: ctx.destinationId },
                select: { id: true, name: true, visitDurationMinutes: true },
            })
            : [];
        const validById = new Map(validSpots.map(s => [s.id, s]));

        // Protect blocks that are visited or already finished
        const visitedIds = new Set(ctx.blocks.filter(b => b.visited).map(b => b.spotId));
        const isProtected = (block) =>
            (block.spotId && visitedIds.has(block.spotId)) ||
            (block.endTime && block.endTime <= ctx.currentTime);

        let created = 0;
        let removed = 0;

        await prisma.$transaction(async (tx) => {
            for (const slot of ctx.day.newSlots || []) {
                const keepIds = (slot.blocks || []).filter(isProtected).map(b => b.id);
                const { count } = await tx.block.deleteMany({
                    where: { slotId: slot.id, id: { notIn: keepIds } },
                });
                removed += count;

                const slotKey = Object.keys(SLOT_TYPE_MAP).find(k => SLOT_TYPE_MAP[k] === slot.slotType);
                const items = (revisedPlan[slotKey] || []).filter(i => i?.spotId && validById.has(i.spotId));
                let order = keepIds.length;
                for (const item of items) {
                    const spot = validById.get(item.spotId);
                    const duration = spot.visitDurationMinutes || 60;
                    const startTime = /^\d{2}:\d{2}$/.test(item.startTime || '') ? item.startTime : null;
                    await tx.block.create({
                        data: {
                            slotId: slot.id,
                            blockType: 'SPOT',
                            spotId: spot.id,
                            title: spot.name,
                            description: item.reasonIncluded || 'Replanned by your Travel Manager',
                            startTime,
                            endTime: startTime ? addMinutesHM(startTime, duration) : null,
                            duration,
                            orderIndex: order++,
                            metadata: { replanned: true, replannedAt: new Date().toISOString() },
                        },
                    });
                    created++;
                }
            }
        });

        logger.info(`[VTM] Replan applied for user ${userId}: ${removed} block(s) replaced with ${created}.`);
        return res.status(200).json({
            success: true,
            message: `Today's plan updated — ${created} stop${created === 1 ? '' : 's'} scheduled.`,
            removed,
            created,
        });
    } catch (error) {
        logger.error('vtm applyReplan error:', error);
        return res.status(500).json({ error: 'Could not apply the plan. Your itinerary is unchanged.' });
    }
}

module.exports = {
    chat,
    replanDay,
    applyReplan,
    buildVtmContext,
    extractFallbackStops,
    isSimpleNextStopQuery,
    buildVtmGroqMessages,
};
