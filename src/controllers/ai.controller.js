const prisma = require('../config/database');
const { generateSmartItinerary, generateMultiDestItinerary, generateItineraryStream, generateCircuitItinerary, generateCircuitItineraryStream } = require('../services/ai.service');
const { normalizeSpotName } = require('../services/aiValidation');
const { enrichTravelTimes, enrichTravelTimesSmart, enforcePacing, enforceSlotAffinity, optimizeSlotOrder, removeClosedDaySpots, relocateForOpeningHours, budgetSlotCapacity, anchorTimes } = require('../services/itineraryPostProcess');

// Deterministic realism pipeline: closed-day removal → sunrise/sunset slot
// fixes → opening-hours relocation → pacing caps → route order → slot time
// budgeting → travel times → concrete start/end times
function runRealismPasses(days, travelStyle, startDate) {
  removeClosedDaySpots(days, startDate);
  enforceSlotAffinity(days);
  relocateForOpeningHours(days);
  enforcePacing(days, travelStyle);
  optimizeSlotOrder(days);
  budgetSlotCapacity(days);
  return days;
}

// Final outputs: real road routing (OSRM, cached) with haversine fallback
async function postProcessItinerary(days, travelStyle, startDate) {
  runRealismPasses(days, travelStyle, startDate);
  await enrichTravelTimesSmart(days);
  anchorTimes(days);
  return days;
}

// Progressive day previews: fast synchronous haversine (final 'complete'
// event re-processes with real road routing)
function postProcessItinerarySync(days, travelStyle, startDate) {
  runRealismPasses(days, travelStyle, startDate);
  enrichTravelTimes(days);
  anchorTimes(days);
  return days;
}
const { generateBodySchema, streamQuerySchema, formatZodError } = require('../validation/aiRequest.schema');
const { checkGeneration, checkTripFeatureAccess } = require('../services/entitlement.service');
const logger = require('../utils/logger');

// Trips longer than this use the per-day sequential pipeline (smaller
// responses per LLM call — avoids max_tokens truncation on long trips)
const SEQUENTIAL_THRESHOLD_DAYS = 5;

// ─── Helper: Fetch current Traveler DNA profile ─────────────────────────

async function fetchTravelerDna(userId) {
  if (!userId) return null;
  try {
    return await prisma.travelerDNAProfile.findFirst({
      where: { userId, isCurrent: true },
      select: { primaryArchetype: true, secondaryArchetype: true, scores: true },
    });
  } catch (err) {
    logger.warn('Failed to fetch traveler DNA, generating without personalization:', err.message);
    return null;
  }
}

// Attach the best community review tip to each spot (data flywheel:
// real traveler insights ground the AI instead of invented "local tips")
async function attachCommunityTips(spots) {
  if (!spots?.length) return spots;
  try {
    const reviews = await prisma.spotReview.findMany({
      where: { spotId: { in: spots.map(s => s.id) }, text: { not: null }, rating: { gte: 4 } },
      orderBy: [{ rating: 'desc' }, { createdAt: 'desc' }],
      select: { spotId: true, text: true },
    });
    const tipBySpot = new Map();
    for (const r of reviews) {
      if (!tipBySpot.has(r.spotId)) tipBySpot.set(r.spotId, r.text);
    }
    return spots.map(s => ({ ...s, communityTip: tipBySpot.get(s.id) || null }));
  } catch (err) {
    logger.warn('Failed to attach community tips:', err.message);
    return spots;
  }
}

// ─── Helper: Log AI Generation ──────────────────────────────────────────

async function logGeneration(userId, meta, params, success = true, errorMessage = null) {
  try {
    await prisma.aIGenerationLog.create({
      data: {
        userId,
        model: meta?.model || 'unknown',
        promptTokens: meta?.promptTokens || 0,
        outputTokens: meta?.outputTokens || 0,
        latencyMs: meta?.latencyMs || 0,
        success,
        errorMessage,
        parameters: params,
        cacheHit: meta?.cacheHit || false,
        fallbackUsed: meta?.fallbackUsed || null,
      },
    });
  } catch (err) {
    logger.warn('Failed to log AI generation:', err.message);
  }
}

// ─── Helper: Map spot names to IDs ──────────────────────────────────────

function mapSpotsToIds(itinerary, spots) {
  const mapping = {};
  spots.forEach(s => {
    mapping[normalizeSpotName(s.name)] = s;
  });

  return itinerary.map((day, idx) => {
    const mappedSlots = {};
    for (const [slot, data] of Object.entries(day.slots || {})) {
      if (Array.isArray(data)) {
        mappedSlots[slot] = data.map(item => {
          const spotName = typeof item === 'string' ? item : item?.spot;
          const rawTip = item?.tip;
          const tipText = (rawTip && typeof rawTip === 'object') ? (rawTip.text || null) : (rawTip || null);
          const tipDetail = (rawTip && typeof rawTip === 'object') ? rawTip : (rawTip ? { text: rawTip, confidence: 'Medium', sourceType: 'local_insight' } : null);

          if (!spotName) {
            return {
              id: null,
              name: 'Free Time',
              latitude: null,
              longitude: null,
              tip: tipText,
              tipDetail: tipDetail,
              alternative: item?.alternative || null,
              reasonIncluded: item?.reasonIncluded || null,
              importanceScore: item?.importanceScore || null,
              travelTimeToNext: item?.travelTimeToNext || null,
            };
          }
          const matchedSpot = mapping[normalizeSpotName(spotName)];
          return {
            id: matchedSpot?.id || null,
            name: matchedSpot?.name || spotName,
            latitude: matchedSpot?.latitude || null,
            longitude: matchedSpot?.longitude || null,
            tags: matchedSpot?.tags || null,
            recommendedVisitSlot: matchedSpot?.recommendedVisitSlot || null,
            openingTime: matchedSpot?.openingTime || null,
            closingTime: matchedSpot?.closingTime || null,
            closedDays: matchedSpot?.closedDays || null,
            visitDurationMinutes: matchedSpot?.visitDurationMinutes || null,
            tip: tipText,
            tipDetail: tipDetail,
            alternative: item?.alternative || null,
            reasonIncluded: item?.reasonIncluded || null,
            importanceScore: item?.importanceScore || null,
            travelTimeToNext: item?.travelTimeToNext || null,
          };
        }).filter(Boolean);
      } else {
        const spotName = typeof data === 'string' ? data : data?.spot;
        const rawTip = data?.tip;
        const tipText = (rawTip && typeof rawTip === 'object') ? (rawTip.text || null) : (rawTip || null);
        const tipDetail = (rawTip && typeof rawTip === 'object') ? rawTip : (rawTip ? { text: rawTip, confidence: 'Medium', sourceType: 'local_insight' } : null);

        if (!spotName) {
          mappedSlots[slot] = [{
            id: null,
            name: 'Free Time',
            latitude: null,
            longitude: null,
            tip: tipText,
            tipDetail: tipDetail,
            alternative: data?.alternative || null,
            reasonIncluded: data?.reasonIncluded || null,
            importanceScore: data?.importanceScore || null,
            travelTimeToNext: data?.travelTimeToNext || null,
          }];
        } else {
          const matchedSpot = mapping[normalizeSpotName(spotName)];
          mappedSlots[slot] = [{
            id: matchedSpot?.id || null,
            name: matchedSpot?.name || spotName,
            latitude: matchedSpot?.latitude || null,
            longitude: matchedSpot?.longitude || null,
            tip: tipText,
            tipDetail: tipDetail,
            alternative: data?.alternative || null,
            reasonIncluded: data?.reasonIncluded || null,
            importanceScore: data?.importanceScore || null,
            travelTimeToNext: data?.travelTimeToNext || null,
          }];
        }
      }
    }

    return {
      ...day,
      day: idx + 1,
      optimizationReason: day.optimizationReason || null,
      theme: day.theme,
      slots: mappedSlots,
    };
  });
}

// ─── POST /ai/generate-itinerary ────────────────────────────────────────

async function generateItinerary(req, res) {
  try {
    const parsed = generateBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: `Invalid request: ${formatZodError(parsed.error)}` });
    }
    const { circuitId, destinationId, destinationIds, tripId, tripLength, travelStyle, travelType, startDate, travelerCount } = parsed.data;

    // Tier gate: free users are limited; Trip Pass / legacy PRO unlocks premium
    const gate = await checkGeneration(req.user?.userId, {
      tripId,
      tripLength,
      destinationCount: circuitId ? 99 : (destinationIds?.length || 1),
      isCircuit: !!circuitId,
    });
    if (!gate.allowed) {
      return res.status(gate.status).json(gate.body);
    }

    const travelerDna = await fetchTravelerDna(req.user?.userId);
    const useSequential = tripLength > SEQUENTIAL_THRESHOLD_DAYS;
    const noopEvent = () => { };

    let result;
    let allSpots = [];
    let destIdList = [];

    if (circuitId) {
      // Fetch circuit with its stops
      const circuit = await prisma.circuit.findUnique({
        where: { id: circuitId },
        include: {
          stops: {
            orderBy: { stopOrder: 'asc' },
            include: { destination: true }
          }
        }
      });

      if (!circuit) {
        return res.status(404).json({ error: 'Circuit not found.' });
      }

      destIdList = circuit.stops.map(s => s.destinationId);

      // Fetch spots for all destinations in the circuit
      allSpots = await prisma.travelSpot.findMany({
        where: { destinationId: { in: destIdList } },
        select: {
          id: true,
          name: true,
          type: true,
          visitDurationMinutes: true,
          recommendedVisitSlot: true,
          priorityScore: true,
          openingTime: true,
          closingTime: true,
          closedDays: true,
          tags: true,
          aiSummary: true,
          reviewScore: true,
          physicalEffort: true,
          mentalEffort: true,
          popularity: true,
          uniqueness: true,
          destinationId: true,
          latitude: true,
          longitude: true,

        },
        orderBy: { priorityScore: 'desc' },
      });

      if (allSpots.length === 0) {
        return res.status(404).json({ error: 'No travel spots found for this circuit\'s destinations.' });
      }

      allSpots = await attachCommunityTips(allSpots);

      const spotsByDest = {};
      for (const spot of allSpots) {
        if (!spotsByDest[spot.destinationId]) spotsByDest[spot.destinationId] = [];
        spotsByDest[spot.destinationId].push(spot);
      }

      const circuitParams = {
        tripLength,
        travelStyle,
        travelType,
        circuit,
        spotsByDest,
        startDate,
        travelerCount,
        userId: req.user?.userId,
        travelerDna,
      };
      result = useSequential
        ? await generateCircuitItineraryStream(circuitParams, noopEvent)
        : await generateCircuitItinerary(circuitParams);

    } else {
      destIdList = destinationIds && destinationIds.length > 0
        ? destinationIds
        : destinationId
          ? [destinationId]
          : [];

      if (destIdList.length === 0 || !tripLength || !travelStyle || !travelType) {
        return res.status(400).json({ error: 'Missing required fields: destinationId(s)/circuitId, tripLength, travelStyle, travelType' });
      }

      const isMultiDest = destIdList.length > 1;

      // Fetch destinations
      const destinations = await prisma.destination.findMany({
        where: { id: { in: destIdList } },
        select: { id: true, name: true, slug: true, avgDays: true },
      });

      if (destinations.length === 0) {
        return res.status(404).json({ error: 'No destinations found.' });
      }

      // Fetch spots for all destinations
      allSpots = await prisma.travelSpot.findMany({
        where: { destinationId: { in: destIdList } },
        select: {
          id: true,
          name: true,
          type: true,
          visitDurationMinutes: true,
          recommendedVisitSlot: true,
          priorityScore: true,
          openingTime: true,
          closingTime: true,
          closedDays: true,
          tags: true,
          aiSummary: true,
          reviewScore: true,
          physicalEffort: true,
          mentalEffort: true,
          popularity: true,
          uniqueness: true,
          destinationId: true,
          latitude: true,
          longitude: true,

        },
        orderBy: { priorityScore: 'desc' },
      });

      if (allSpots.length === 0) {
        return res.status(404).json({ error: 'No travel spots found for these destinations.' });
      }

      allSpots = await attachCommunityTips(allSpots);

      if (isMultiDest) {
        // Tier 2: Multi-destination
        const spotsByDest = {};
        for (const spot of allSpots) {
          if (!spotsByDest[spot.destinationId]) spotsByDest[spot.destinationId] = [];
          spotsByDest[spot.destinationId].push(spot);
        }

        const multiParams = {
          tripLength,
          travelStyle,
          travelType,
          destinations,
          spotsByDest,
          startDate,
          travelerCount,
          userId: req.user?.userId,
          travelerDna,
        };
        result = useSequential
          ? await generateItineraryStream({ ...multiParams, isMultiDest: true }, noopEvent)
          : await generateMultiDestItinerary(multiParams);
      } else {
        // Tier 1: Single destination
        const singleParams = {
          tripLength,
          travelStyle,
          travelType,
          spots: allSpots,
          destinations,
          startDate,
          travelerCount,
          userId: req.user?.userId,
          travelerDna,
        };
        result = useSequential
          ? await generateItineraryStream({ ...singleParams, isMultiDest: false }, noopEvent)
          : await generateSmartItinerary(singleParams);
      }
    }

    // Map spot names back to IDs, then repair pacing + compute real travel times
    const formattedItinerary = result.itinerary
      ? await postProcessItinerary(mapSpotsToIds(result.itinerary.slice(0, tripLength), allSpots), travelStyle, startDate)
      : [];

    // Tier 5: Log generation
    await logGeneration(req.user?.userId, result._meta, {
      destinations: destIdList,
      circuitId: circuitId || null,
      tripLength,
      travelStyle,
      travelType,
      isCircuit: !!circuitId,
    });

    // Increment AI generation count
    if (req.user?.userId) {
      await prisma.user.update({
        where: { id: req.user.userId },
        data: { aiGenerationsCount: { increment: 1 } },
      }).catch(() => { });
    }

    const rawPacking = result.packingTips;
    const smartPacking = (rawPacking && typeof rawPacking === 'object' && !Array.isArray(rawPacking)) ? rawPacking : {
      essentialItems: Array.isArray(rawPacking) ? rawPacking : [],
      recommendedItems: [],
      optionalItems: []
    };
    const packingTips = Array.isArray(rawPacking) ? rawPacking : [
      ...(rawPacking?.essentialItems || []),
      ...(rawPacking?.recommendedItems || []),
      ...(rawPacking?.optionalItems || [])
    ];

    return res.status(200).json({
      message: 'Smart itinerary generated.',
      itinerary: formattedItinerary,
      meta: {
        model: result._meta?.model,
        latencyMs: result._meta?.latencyMs,
        cached: result._cacheHit || false,
      },
      extras: {
        destinationAllocation: result.destinationAllocation || null,
        dayAllocation: result.dayAllocation || null,
        packingTips: packingTips,
        smartPacking: smartPacking,
        localExperiences: result.localExperiences || null,
        hostels: result.hostels || null,
        bestTimeToVisit: result.bestTimeToVisit || null,
        budgetEstimate: result.budgetEstimate || null,
      },
    });

  } catch (error) {
    logger.error('generateItinerary Controller error:', error);

    // Log failure
    await logGeneration(req.user?.userId, error.meta, req.body, false, error.message);

    return res.status(500).json({ error: error.message || 'Internal server error' });
  }
}

// ─── GET /ai/stream-itinerary (SSE - Tier 4) ────────────────────────────

async function streamItinerary(req, res) {
  let heartbeat;
  const abortController = new AbortController();
  try {
    const parsedQuery = streamQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      return res.status(400).json({ error: `Invalid request: ${formatZodError(parsedQuery.error)}` });
    }
    const { circuitId, destinationId, destinationIds, tripId, tripLength, travelStyle, travelType, startDate, travelerCount } = parsedQuery.data;
    logger.info(`StreamItinerary requested: circuitId=${circuitId}, destId=${destinationId}, destIds=${destinationIds}, tripLength=${tripLength}`);

    // Tier gate — delivered as an SSE error event because EventSource
    // clients cannot read non-200 response bodies
    const gate = await checkGeneration(req.user?.userId, {
      tripId,
      tripLength,
      destinationCount: circuitId ? 99 : (destinationIds ? destinationIds.split(',').length : 1),
      isCircuit: !!circuitId,
    });
    if (!gate.allowed) {
      if (req.headers.accept?.includes('text/event-stream')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(`event: error\ndata: ${JSON.stringify(gate.body)}\n\n`);
        return res.end();
      }
      return res.status(gate.status).json(gate.body);
    }

    const parsedTripLength = tripLength;

    const travelerDna = await fetchTravelerDna(req.user?.userId);

    let allSpots = [];
    let destIdList = [];
    let circuit = null;

    if (circuitId) {
      circuit = await prisma.circuit.findUnique({
        where: { id: circuitId },
        include: {
          stops: {
            orderBy: { stopOrder: 'asc' },
            include: { destination: true }
          }
        }
      });

      if (!circuit) {
        return res.status(404).json({ error: 'Circuit not found.' });
      }

      destIdList = circuit.stops.map(s => s.destinationId);

      allSpots = await prisma.travelSpot.findMany({
        where: { destinationId: { in: destIdList } },
        select: {
          id: true,
          name: true,
          type: true,
          visitDurationMinutes: true,
          recommendedVisitSlot: true,
          priorityScore: true,
          openingTime: true,
          closingTime: true,
          closedDays: true,
          tags: true,
          aiSummary: true,
          reviewScore: true,
          physicalEffort: true,
          mentalEffort: true,
          popularity: true,
          uniqueness: true,
          destinationId: true,
          latitude: true,
          longitude: true,

        },
        orderBy: { priorityScore: 'desc' },
      });

      if (allSpots.length === 0) {
        return res.status(404).json({ error: 'No spots found for this circuit\'s destinations.' });
      }
    } else {
      destIdList = destinationIds
        ? (Array.isArray(destinationIds) ? destinationIds : destinationIds.split(','))
        : destinationId
          ? [destinationId]
          : [];

      if (destIdList.length === 0) {
        return res.status(400).json({ error: 'Missing destinationId or circuitId.' });
      }

      allSpots = await prisma.travelSpot.findMany({
        where: { destinationId: { in: destIdList } },
        select: {
          id: true,
          name: true,
          type: true,
          visitDurationMinutes: true,
          recommendedVisitSlot: true,
          priorityScore: true,
          openingTime: true,
          closingTime: true,
          closedDays: true,
          tags: true,
          aiSummary: true,
          reviewScore: true,
          physicalEffort: true,
          mentalEffort: true,
          popularity: true,
          uniqueness: true,
          destinationId: true,
          latitude: true,
          longitude: true,

        },
        orderBy: { priorityScore: 'desc' },
      });

      if (allSpots.length === 0) {
        logger.warn(`No spots found for destinations: ${destIdList.join(', ')}`);
        return res.status(404).json({ error: 'No spots found' });
      }
    }

    allSpots = await attachCommunityTips(allSpots);

    logger.info(`Found ${allSpots.length} spots for generation.`);

    // Set SSE headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });

    // Send initial start event
    res.write('event: start\ndata: {"status":"generating"}\n\n');

    // Heartbeat mechanism to keep connection alive during long AI processing
    heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keep-alive\n\n');
      }
    }, 15000); // Every 15 seconds

    // Client disconnect: stop heartbeat and abort in-flight LLM calls
    res.on('close', () => {
      if (res.writableEnded) return; // normal completion also fires 'close'
      logger.info('SSE client disconnected, aborting AI generation.');
      clearInterval(heartbeat);
      abortController.abort();
    });

    // Shared SSE writer: maps day events to spot IDs, repairs pacing,
    // computes real travel times, and never writes to a closed stream
    const writeEvent = (event, data) => {
      if (res.writableEnded) return;
      if (event === 'chunk') {
        res.write(`event: chunk\ndata: ${JSON.stringify({ delta: data })}\n\n`);
        return;
      }
      let eventData = data;
      if (event === 'day_ready' || (event && event.toUpperCase().startsWith('DAY_') && event.toUpperCase().endsWith('_READY'))) {
        try {
          const mappedDay = mapSpotsToIds([data], allSpots)[0];
          eventData = postProcessItinerarySync([mappedDay], travelStyle, startDate)[0];
        } catch (err) {
          logger.warn('Failed to map spots to IDs during stream:', err.message);
        }
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(eventData)}\n\n`);
    };

    let result;

    if (circuitId) {
      const spotsByDest = {};
      for (const spot of allSpots) {
        if (!spotsByDest[spot.destinationId]) spotsByDest[spot.destinationId] = [];
        spotsByDest[spot.destinationId].push(spot);
      }

      result = await generateCircuitItineraryStream({
        tripLength: parsedTripLength,
        travelStyle,
        travelType,
        circuit,
        spotsByDest,
        startDate,
        travelerCount: travelerCount || 1,
        userId: req.user?.userId,
        travelerDna,
        signal: abortController.signal,
      }, writeEvent);
    } else {
      const isMultiDest = destIdList.length > 1;

      // Build params
      const streamParams = {
        tripLength: parsedTripLength,
        travelStyle,
        travelType,
        startDate,
        travelerCount: travelerCount || 1,
        userId: req.user?.userId,
        isMultiDest,
        travelerDna,
        signal: abortController.signal,
      };

      const destinations = await prisma.destination.findMany({
        where: { id: { in: destIdList } },
        select: { id: true, name: true, slug: true, avgDays: true },
      });

      if (isMultiDest) {
        const spotsByDest = {};
        for (const spot of allSpots) {
          if (!spotsByDest[spot.destinationId]) spotsByDest[spot.destinationId] = [];
          spotsByDest[spot.destinationId].push(spot);
        }
        streamParams.destinations = destinations;
        streamParams.spotsByDest = spotsByDest;
      } else {
        streamParams.spots = allSpots;
        streamParams.destinations = destinations;
      }

      // Stream chunks and custom stage/day events to client
      result = await generateItineraryStream(streamParams, writeEvent);
    }

    // Map spot names to IDs, repair pacing, compute real travel times
    const formattedItinerary = result.itinerary
      ? await postProcessItinerary(mapSpotsToIds(result.itinerary.slice(0, parsedTripLength), allSpots), travelStyle, startDate)
      : [];

    const rawPacking = result.packingTips;
    const smartPacking = (rawPacking && typeof rawPacking === 'object' && !Array.isArray(rawPacking)) ? rawPacking : {
      essentialItems: Array.isArray(rawPacking) ? rawPacking : [],
      recommendedItems: [],
      optionalItems: []
    };
    const packingTips = Array.isArray(rawPacking) ? rawPacking : [
      ...(rawPacking?.essentialItems || []),
      ...(rawPacking?.recommendedItems || []),
      ...(rawPacking?.optionalItems || [])
    ];

    // Send final result
    if (!res.writableEnded) {
      res.write(`event: complete\ndata: ${JSON.stringify({
        itinerary: formattedItinerary,
        meta: {
          model: result._meta?.model,
          latencyMs: result._meta?.latencyMs,
        },
        extras: {
          destinationAllocation: result.destinationAllocation || null,
          dayAllocation: result.dayAllocation || null,
          packingTips: packingTips,
          smartPacking: smartPacking,
          localExperiences: result.localExperiences || null,
          hostels: result.hostels || null,
          bestTimeToVisit: result.bestTimeToVisit || null,
          budgetEstimate: result.budgetEstimate || null,
        },
      })}\n\n`);
    }

    clearInterval(heartbeat);
    res.end();

    // Log generation
    await logGeneration(req.user?.userId, result._meta, {
      destinations: destIdList,
      circuitId: circuitId || null,
      tripLength: parsedTripLength,
      travelStyle,
      travelType,
      isCircuit: !!circuitId,
      streamed: true,
    });

    // Increment count
    if (req.user?.userId) {
      await prisma.user.update({
        where: { id: req.user.userId },
        data: { aiGenerationsCount: { increment: 1 } },
      }).catch(() => { });
    }

  } catch (error) {
    if (heartbeat) clearInterval(heartbeat);

    // Client disconnected mid-generation — nothing to respond to
    if (error.aborted || abortController.signal.aborted) {
      logger.info('AI stream generation aborted (client disconnected).');
      if (!res.writableEnded) res.end();
      return;
    }

    logger.error('streamItinerary error:', error);

    // Try sending error via SSE if headers were already sent
    if (res.headersSent) {
      if (!res.writableEnded) {
        res.write(`event: error\ndata: ${JSON.stringify({ error: error.message })}\n\n`);
        res.end();
      }
    } else {
      res.status(500).json({ error: error.message });
    }
  }
}

// ─── POST /ai/save-itinerary (unchanged from before) ────────────────────

async function saveItinerary(req, res) {
  try {
    const { tripId, itinerary } = req.body;

    if (!tripId || !itinerary) {
      return res.status(400).json({ error: 'Missing tripId or itinerary.' });
    }

    const trip = await prisma.trip.findUnique({
      where: { id: tripId },
      include: { tripDays: true },
    });

    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    const slotTimes = {
      morning: { start: '09:00', end: '12:00' },
      afternoon: { start: '14:00', end: '17:00' },
      evening: { start: '19:00', end: '21:00' },
    };

    const itemsToCreate = [];

    for (const dayData of itinerary) {
      const day = trip.tripDays.find(d => d.dayNumber === dayData.day);
      if (!day) continue;

      let order = 1;
      for (const [slot, spotsList] of Object.entries(dayData.slots || {})) {
        const arr = Array.isArray(spotsList) ? spotsList : [spotsList].filter(Boolean);
        for (const spot of arr) {
          if (!spot || !spot.id) continue;

          itemsToCreate.push({
            tripDayId: day.id,
            travelSpotId: spot.id,
            startTime: slotTimes[slot]?.start || '09:00',
            endTime: slotTimes[slot]?.end || '12:00',
            orderIndex: order++,
            notes: `AI generated ${slot} visit`,
          });
        }
      }
    }

    const savedDayIds = await prisma.$transaction(async (tx) => {
      await tx.itineraryItem.deleteMany({
        where: { tripDay: { tripId } },
      });
      await tx.itineraryDay.deleteMany({
        where: { tripId },
      });

      await tx.itineraryItem.createMany({
        data: itemsToCreate,
      });

      const dayIds = [];

      for (const dayData of itinerary) {
        const tripDay = trip.tripDays.find(d => d.dayNumber === dayData.day);
        if (!tripDay) continue;

        let dayDestinationId = trip.destinationId;
        const spotIds = [];
        for (const spotsList of Object.values(dayData.slots || {})) {
          const arr = Array.isArray(spotsList) ? spotsList : [spotsList].filter(Boolean);
          for (const spot of arr) {
            if (spot && spot.id) spotIds.push(spot.id);
          }
        }
        if (spotIds.length > 0) {
          const dbSpots = await tx.travelSpot.findMany({
            where: { id: { in: spotIds } },
            select: { destinationId: true },
          });
          if (dbSpots.length > 0) {
            dayDestinationId = dbSpots[0].destinationId;
          }
        }

        const itDay = await tx.itineraryDay.create({
          data: {
            tripId,
            dayNumber: dayData.day,
            date: tripDay.date,
            destinationId: dayDestinationId,
          },
        });

        dayIds.push(itDay.id);

        for (const [slot, spotsList] of Object.entries(dayData.slots || {})) {
          const arr = Array.isArray(spotsList) ? spotsList : [spotsList].filter(Boolean);
          const validSpots = arr.filter(s => s && s.id);
          if (validSpots.length === 0) continue;

          const itSlot = await tx.itinerarySlot.create({
            data: {
              dayId: itDay.id,
              slotType: slot.toUpperCase(),
              startTime: slotTimes[slot]?.start || '09:00',
              endTime: slotTimes[slot]?.end || '12:00',
            },
          });

          let visitOrder = 1;
          for (const spot of validSpots) {
            await tx.itinerarySpot.create({
              data: {
                slotId: itSlot.id,
                spotId: spot.id,
                visitOrder: visitOrder++,
                travelMinutesFromPrevious: 0,
              },
            });
          }
        }
      }

      return dayIds;
    });

    const { migrateDayToModern, recalculateDayRoutes } = require('../services/itinerary.service');
    for (const dayId of savedDayIds) {
      try {
        await migrateDayToModern(dayId);
        await recalculateDayRoutes(dayId);
      } catch (err) {
        logger.error(`Failed to migrate or recalculate routes for day ${dayId}:`, err);
      }
    }

    return res.status(200).json({ message: 'Itinerary saved successfully.' });

  } catch (error) {
    logger.error('saveItinerary error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

function normalizeExpenseCategory(title = '', rawCategory = '') {
  const text = `${title} ${rawCategory}`.toLowerCase();
  if (/food|lunch|dinner|breakfast|cafe|coffee|snack|tea|chai|meal|restaurant|momo|beer|drink|maggi|water|bakery|diner/i.test(text)) {
    return 'Food';
  }
  if (/fuel|petrol|diesel|cab|taxi|bike|scooter|bus|train|flight|auto|rickshaw|toll|fare|transport|parking|ferry/i.test(text)) {
    return 'Transport';
  }
  if (/hotel|hostel|stay|resort|room|homestay|lodge|airbnb|tent|camp|bed/i.test(text)) {
    return 'Accommodation';
  }
  if (/ticket|entry|pass|trek|guide|boat|rafting|safari|activity|scuba|bungee|fee|museum|monument/i.test(text)) {
    return 'Activity';
  }
  if (/shop|souvenir|market|shawl|tea packet|clothes|gift|dress|craft/i.test(text)) {
    return 'Shopping';
  }
  return 'Other';
}

function detectJournalMood(content = '') {
  const lower = content.toLowerCase();
  if (/adventur|hike|trek|climb|ride|speed|rush|mount/i.test(lower)) return 'ADVENTUROUS';
  if (/peace|calm|quiet|sunset|sunrise|view|scenic|relax|mist|river/i.test(lower)) return 'PEACEFUL';
  if (/excite|amaz|wow|love|epic|stunning|unreal|great|fun/i.test(lower)) return 'EXCITED';
  if (/tired|exhaust|heavy|long day|rest|sleepy/i.test(lower)) return 'TIRED';
  if (/thank|grateful|blessed|kind|hospitable|warm/i.test(lower)) return 'GRATEFUL';
  return 'HAPPY';
}

// ─── Agent A: The Travenic Trip Assistant (Floating Concierge) ──────────
// POST /api/v1/ai/chat
async function chatWithAssistant(req, res) {
  try {
    const userId = req.user?.userId;
    const {
      tripId: incomingTripId,
      messages,
      message,
      history,
      location,
      fallbackStopId = null,
      fallbackAreaName = null,
      areaConfirmed = false,
      clientPlatform: bodyPlatform = null,
    } = req.body || {};
    const clientPlatform = bodyPlatform || req.headers?.['x-travenic-client'] || null;

    if (location !== null && location !== undefined) {
      const { validateLocationPayload } = require('../services/location.service');
      const { sanitizeErrorMessage } = require('../utils/redactCoordinates');
      const validation = validateLocationPayload(location);
      if (!validation.valid) {
        return res.status(400).json({ error: sanitizeErrorMessage(validation.error), code: 'INVALID_LOCATION' });
      }
    }

    let tripId = incomingTripId;

    if (!tripId && userId) {
      try {
        const activeTrip = await prisma.trip.findFirst({
          where: {
            OR: [{ userId }, { members: { some: { userId } } }],
            status: { in: ['ONGOING', 'PLANNED', 'CONFIRMED'] },
          },
          orderBy: { updatedAt: 'desc' },
          select: { id: true },
        });
        if (activeTrip) tripId = activeTrip.id;
      } catch (e) {
        // non-blocking
      }
    }

    // Extract latest user message before feature gate so FREE / no-trip users can use search_nearby
    let latestUserMsg = '';
    if (Array.isArray(messages) && messages.length > 0) {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user' && messages[i].content) {
          latestUserMsg = String(messages[i].content).trim();
          break;
        }
      }
    } else if (message) {
      latestUserMsg = String(message).trim();
    }

    const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
    const { shouldHandleAsNearbySearch, runSharedNearbyChat, parseNearbyIntentDeterministic, executeNearbySearch } = require('../services/nearbySearch.service');
    const { buildVtmContext } = require('./vtm.controller');
    const isNearbyQuestion = shouldHandleAsNearbySearch(latestUserMsg);

    let featureGate = { allowed: true };
    if (userId) {
      featureGate = await checkTripFeatureAccess(userId, tripId, 'Kora AI Concierge');
      if (!featureGate.allowed) {
        if (isNearbyQuestion && VTM_LIVE_CONFIG.freeNearbySearchEnabled) {
          const vtmCtx = await buildVtmContext(userId, tripId).catch(() => null);
          const nearbyOut = await runSharedNearbyChat({
            message: latestUserMsg,
            history: Array.isArray(messages) ? messages : history,
            userId,
            tripId,
            ctx: vtmCtx,
            incomingLocation: location,
            fallbackStopId,
            fallbackAreaName,
            clientPlatform,
            chatSource: 'kora',
          });
          if (nearbyOut.ok === false) {
            return res.status(nearbyOut.status || 400).json({ error: nearbyOut.error, code: nearbyOut.code || 'INVALID_LOCATION' });
          }
          return res.status(200).json({
            answer: nearbyOut.answer,
            cards: nearbyOut.cards || [],
            searchMeta: nearbyOut.searchMeta || null,
            limitReached: Boolean(nearbyOut.limitReached),
            needsLocationAction: Boolean(nearbyOut.needsLocationAction),
            locationStatus: nearbyOut.locationStatus || null,
            source: nearbyOut.source,
          });
        }
        return res.status(featureGate.status).json(featureGate.body);
      }
    }

    // ─── 0. Deterministic Expense Handler in Concierge Chat ────────────
    const expenseRegex = /(?:add|log|record|track|update|save|spent|paid)\s+(?:an?\s+)?(?:expense\s+(?:of\s+)?)?(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:(?:for|on|at|towards)\s+([^.\n]+?))?(?:\s+(?:under|in|category)\s+([a-zA-Z]+))?$/i;
    const directSpentRegex = /(?:spent|paid)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:(?:for|on|at|towards)\s+([^.\n]+?))?$/i;
    const expMatch = latestUserMsg.match(expenseRegex) || latestUserMsg.match(directSpentRegex);

    if (expMatch && parseFloat(expMatch[1]) > 0) {
      const amount = parseFloat(expMatch[1]);
      let title = expMatch[2]?.trim() || 'Trip Expense';
      title = title.replace(/^(?:for|on|at|towards)\s+/i, '').trim() || 'Trip Expense';
      const category = normalizeExpenseCategory(title, expMatch[3]);

      let targetTrip = null;
      if (tripId) {
        targetTrip = await prisma.trip.findFirst({ where: { id: tripId } });
      }
      if (!targetTrip && userId) {
        targetTrip = await prisma.trip.findFirst({
          where: {
            OR: [{ userId }, { members: { some: { userId } } }],
            status: { in: ['ONGOING', 'PLANNED', 'CONFIRMED'] },
          },
          orderBy: { updatedAt: 'desc' },
        });
      }

      if (targetTrip) {
        const finalUserId = userId || targetTrip.userId;
        const savedExpense = await prisma.expense.create({
          data: {
            tripId: targetTrip.id,
            userId: finalUserId,
            title,
            amount,
            category,
            date: new Date(),
            currency: 'INR',
          }
        });

        return res.status(200).json({
          answer: `Recorded ₹${amount.toLocaleString('en-IN')} for **${title}** under **${category}** in your trip expenses! 💸\n\n• **Amount**: ₹${amount.toLocaleString('en-IN')}\n• **Trip**: ${targetTrip.title}\n• **Category**: ${category}\n\nYour trip Expense Tracker & balances have been updated instantly. Would you like to log anything else or check your remaining budget?`,
          expenseRecorded: {
            id: savedExpense.id,
            title: savedExpense.title,
            amount: savedExpense.amount,
            category: savedExpense.category,
            tripTitle: targetTrip.title,
            tripId: targetTrip.id,
          },
          source: 'kora_expense_action',
        });
      }
    }

    // ─── 0. Deterministic Journal Handler in Concierge Chat ───────────
    const journalRegex = /(?:add\s+(?:a\s+)?(?:to\s+)?journal|journal\s*(?:entry|note)?|write\s+(?:a\s+)?note|trip\s+note|remember\s+this|log\s+memory)[\s:]+(.*)/i;
    const jMatch = latestUserMsg.match(journalRegex);

    if (jMatch && jMatch[1]?.trim()) {
      const content = jMatch[1].trim();
      const mood = detectJournalMood(content);

      let targetTrip = null;
      if (tripId) {
        targetTrip = await prisma.trip.findFirst({ where: { id: tripId } });
      }
      if (!targetTrip && userId) {
        targetTrip = await prisma.trip.findFirst({
          where: {
            OR: [{ userId }, { members: { some: { userId } } }],
            status: { in: ['ONGOING', 'PLANNED', 'CONFIRMED'] },
          },
          orderBy: { updatedAt: 'desc' },
        });
      }

      if (targetTrip) {
        const finalUserId = userId || targetTrip.userId;
        const savedNote = await prisma.tripNote.create({
          data: {
            tripId: targetTrip.id,
            userId: finalUserId,
            content,
            mood,
            dayNumber: 1,
          }
        });

        return res.status(200).json({
          answer: `Added to your travel journal! 📝✨\n\n"${content}"\n\n• **Trip**: ${targetTrip.title}\n• **Vibe**: ${mood}\n\nYour reflection is saved in your trip memories!`,
          journalRecorded: {
            id: savedNote.id,
            content: savedNote.content,
            mood: savedNote.mood,
            tripTitle: targetTrip.title,
            tripId: targetTrip.id,
          },
          source: 'kora_journal_action',
        });
      }
    }

    // 1. Fetch User details
    let userRecord = null;
    if (userId) {
      try {
        userRecord = await prisma.user.findUnique({
          where: { id: userId },
          select: { fullName: true, role: true }
        });
      } catch (e) {
        // non-blocking
      }
    }

    // 2. Fetch Traveler DNA
    const travelerDna = await fetchTravelerDna(userId);

    // 3. Fetch Trip Blueprint & Real-Time Status
    let trip = null;
    let circuitNames = 'Travenic Verified Network';
    let arrival = 'Not specified';
    let departure = 'Not specified';
    const daySummaries = [];

    if (tripId) {
      trip = await prisma.trip.findFirst({
        where: { id: tripId },
        include: {
          destination: { select: { id: true, name: true, description: true } },
          destinations: { include: { destination: { select: { id: true, name: true } } } },
          startDetails: true,
          endDetails: true,
          itineraryDays: {
            orderBy: { dayNumber: 'asc' },
            include: {
              destination: { select: { id: true, name: true } },
              newSlots: {
                orderBy: { slotType: 'asc' },
                include: {
                  blocks: {
                    orderBy: { startTime: 'asc' },
                    include: { spot: { select: { id: true, name: true, type: true, openingTime: true, closingTime: true, entryFee: true } } }
                  }
                }
              }
            }
          },
          tripDays: {
            orderBy: { dayNumber: 'asc' },
            include: {
              itineraryItems: {
                orderBy: { orderIndex: 'asc' },
                include: { travelSpot: { select: { id: true, name: true, type: true, openingTime: true, closingTime: true, entryFee: true } }, activity: true }
              }
            }
          }
        }
      });
    }

    if (trip) {
      circuitNames = trip.destinations?.length > 0
        ? trip.destinations.map(d => d.destination?.name).filter(Boolean).join(' ➔ ')
        : trip.destination?.name || 'Local Destination';

      // Format schedule stops
      if (trip.itineraryDays?.length > 0) {
        for (const iday of trip.itineraryDays) {
          const spots = [];
          for (const slot of iday.newSlots || []) {
            for (const b of slot.blocks || []) {
              spots.push(`${b.title} (${slot.slotType}${b.startTime ? ` @ ${b.startTime}` : ''})`);
            }
          }
          daySummaries.push(`Day ${iday.dayNumber}: ${spots.join(', ') || 'Free exploration'}`);
        }
      } else if (trip.tripDays?.length > 0) {
        for (const td of trip.tripDays) {
          const spots = (td.itineraryItems || []).map(i => i.travelSpot?.name || i.activity?.name || 'Stop');
          daySummaries.push(`Day ${td.dayNumber}: ${spots.join(', ') || 'Free exploration'}`);
        }
      }

      // Transit details
      arrival = trip.startDetails
        ? `${trip.startDetails.mode || 'Travel'} arriving at ${trip.startDetails.arrivalTime || 'N/A'} from ${trip.startDetails.fromLocation || 'origin'}`
        : 'Not specified';
      departure = trip.endDetails
        ? `${trip.endDetails.mode || 'Travel'} departing at ${trip.endDetails.departureTime || 'N/A'} to ${trip.endDetails.toLocation || 'destination'}`
        : 'Not specified';
    }

    const { buildDnaPromptBlock } = require('../services/ai.service');

    // 4. Build System Prompt with Strict Database Grounding Pipeline
    const systemPrompt = `You are Kora, Travenic's signature proprietary travel intelligence companion.
You are street-smart, warm, culturally attuned, energetic, concise, and 100% GROUNDED IN TRAVENIC'S DATABASE.

Your Name & Brand:
- Name: Kora (inspired by the transformative circuits and expeditions of Himalayan and global travel culture).
- Identity: Travenic's personal AI travel companion.

Traveler Identity:
- Name: ${userRecord?.fullName || 'Traveler'}
- Role/Tier: ${userRecord?.role || 'Explorer'}

Traveler DNA Psychometrics:
${buildDnaPromptBlock(travelerDna)}

Trip Blueprint & Real-Time Logistics:
- Trip Title: "${trip?.title || 'General Travel Consultation'}"
- Route / Destinations: ${circuitNames}
- Temporal Status: ${trip?.status || 'EXPLORING'} (Dates: ${trip?.startDate ? new Date(trip.startDate).toDateString() : 'Flexible'} to ${trip?.endDate ? new Date(trip.endDate).toDateString() : 'Flexible'})
- Party Size: ${trip?.travelerCount || 1} traveler(s)
- Travel Style: ${trip?.travelStyle || 'Balanced'} | Pace: ${trip?.travelType || 'Adventure'}
- Transit Logistics: Arrival: [${arrival}], Return: [${departure}]
- Planned Itinerary Blueprint:
${daySummaries.join('\n') || 'No days scheduled yet.'}

Autonomous Grounding Capabilities:
You have autonomous tool-calling access to Travenic's verified databases:
1. \`search_exclusive_listings\`: Query Travenic's curated partners for stays, hostels, hotels, food & dining, shopping, and experiences.
2. \`search_travel_spots\`: Query verified database of monuments, waterfalls, viewpoints, caves, and cultural landmarks.
3. \`search_marketplace_rentals\`: Query verified rental bikes (Royal Enfield Himalayan, Classic 350, Activa) and private cabs with drivers in Travenic.
4. \`search_activities\`: Query verified adventure activities, treks, river rafting, and guided tours in Travenic.
5. \`list_verified_destinations\`: Query all verified destinations and states available in Travenic.
6. \`log_trip_expense\`: Record an expense for food, fuel, stays, tickets, cabs, or shopping directly into the user's trip expenses.
7. \`add_trip_journal_note\`: Save a travel memory, reflection, thought, or note to the user's trip travel journal.
8. \`get_trip_expenses_summary\`: Check total amount spent and recent logged expenses on this trip.

CRITICAL OPERATING RULES:
1. 100% DATABASE GROUNDING: Every recommendation, spot, timing, and fee you mention MUST come strictly from Travenic's verified database. NEVER invent or recommend places, hotels, or rental providers that do not exist in Travenic's database. If a location is outside Travenic's database, state that Travenic's verified database specializes in our covered destinations and guide the user to those verified destinations.
2. ZERO THIRD-PARTY PLATFORMS: NEVER mention, recommend, or refer to ANY third-party external apps, booking engines, or competitor websites (e.g., NEVER mention Zoomcar, MakeMyTrip, Drivezy, Royal Brothers, Goibibo, Booking.com, Agoda, Ola, Uber, etc.). Doing so is strictly forbidden.
3. TRAVENIC MARKETPLACE BOOKINGS: When the user asks about renting a bike, booking a private cab, booking a stay, or reserving an activity:
   - Inform them that verified bookings are available directly in Travenic Marketplace with zero markup and instant vouchers!
   - Ask them: "Which of your active trips is this for, or which city would you like to book for?" (Mention their active trip destination or top cities like Guwahati, Shillong, Tawang).
4. When asked for restaurant, hotel, hostel, rental, activity, or spot recommendations, ALWAYS trigger your tools to query verified listings from the database.
5. ANSWER FORMAT RULES (SIMPLE, USER-FRIENDLY & CLEAN):
   - Keep answers brief, modern, and easy to read on mobile screens (2 to 4 short bullet points or sentences max).
   - Structure with friendly emojis (e.g. 📍 for spots, 💰 for prices, 🍽️ for food, 📝 for journal, 💸 for expenses).
   - When logging an expense, confirm cleanly: "Recorded ₹[amount] for [title] under [category] in your trip expenses! 💸"
   - When writing in the journal, confirm warmly: "Added to your travel journal! ✨"
   - NEVER use markdown blockquotes (do NOT use ">" characters).
   - NEVER output markdown tables or multi-nested bullet points.
   - End with one short, friendly follow-up question.
6. Speak in Kora's voice: warm, inspiring, witty, proactive, and street-smart.`;

    // 5. Construct & sanitize message payload
    const conversation = [{ role: 'system', content: systemPrompt }];

    if (Array.isArray(messages) && messages.length > 0) {
      // Standard OpenAI / Vercel AI SDK format [{ role, content }]
      for (const m of messages.slice(-10)) {
        if (m.role && m.content) {
          conversation.push({
            role: m.role === 'user' ? 'user' : 'assistant',
            content: String(m.content),
          });
        }
      }
    } else if (message) {
      // Single message + history format
      if (Array.isArray(history)) {
        for (const h of history.slice(-6)) {
          conversation.push({
            role: h.sender === 'user' ? 'user' : 'assistant',
            content: String(h.text || h.content || ''),
          });
        }
      }
      conversation.push({ role: 'user', content: String(message) });
    } else {
      return res.status(400).json({ error: 'Either messages array or message text is required.' });
    }

    // 6. Call Groq with autonomous tool calling & dynamic synthesis follow-up
    const { callGroqChatWithTools } = require('../services/ai.service');
    const vtmCtxForKora = isNearbyQuestion && userId ? await buildVtmContext(userId, tripId).catch(() => null) : null;
    const result = await callGroqChatWithTools(conversation, {
      prisma,
      userId,
      tripId,
      nearbyContext: {
        ctx: vtmCtxForKora,
        incomingLocation: location || null,
        fallbackStopId,
        fallbackAreaName,
        clientPlatform,
        chatSource: 'kora',
      },
    });

    let nearbyRes = result.nearbyResult || null;
    let finalAnswerText = result.answer;
    if (isNearbyQuestion && !nearbyRes) {
      const intent = parseNearbyIntentDeterministic(latestUserMsg);
      nearbyRes = await executeNearbySearch({
        ...intent,
        userId,
        ctx: vtmCtxForKora,
        incomingLocation: location || null,
        fallbackStopId,
        fallbackAreaName,
        clientPlatform,
        chatSource: 'kora',
      });
      if (!finalAnswerText || finalAnswerText.length < 10) {
        finalAnswerText = nearbyRes.answer;
      }
    }

    // 7. Telemetry logging
    const { sanitizeErrorMessage } = require('../utils/redactCoordinates');
    await logGeneration(userId || 'anonymous-chat', result.meta, {
      tripId,
      promptType: 'concierge_chat',
      toolCallsCount: result.toolCallsExecuted?.length || 0,
    }, true).catch(err => logger.warn('Failed to log concierge telemetry:', sanitizeErrorMessage(err)));

    const expenseTool = result.toolCallsExecuted?.find(t => t.name === 'log_trip_expense');
    const journalTool = result.toolCallsExecuted?.find(t => t.name === 'add_trip_journal_note');

    return res.status(200).json({
      answer: finalAnswerText,
      toolCalls: result.toolCallsExecuted,
      cards: nearbyRes?.cards || undefined,
      searchMeta: nearbyRes
        ? {
            category: nearbyRes.category,
            anchor: nearbyRes.anchor,
            anchorLabel: nearbyRes.anchorLabel,
            searchedRadiusKm: nearbyRes.searchedRadiusKm,
            widenedFromKm: nearbyRes.widenedFromKm,
            externalCapReached: nearbyRes.externalCapReached,
            providerFailed: nearbyRes.providerFailed,
            osrmUsed: nearbyRes.osrmUsed,
            noResults: nearbyRes.noResults,
            hasMore: Boolean(nearbyRes.hasMore),
            offset: nearbyRes.offset || 0,
            totalAvailable: nearbyRes.totalAvailable || 0,
            searchParams: nearbyRes.searchParams,
            attribution: nearbyRes.attribution,
          }
        : undefined,
      expenseRecorded: expenseTool?.payload || undefined,
      journalRecorded: journalTool?.payload || undefined,
      meta: result.meta,
    });

  } catch (error) {
    const { sanitizeErrorMessage } = require('../utils/redactCoordinates');
    const safeMsg = sanitizeErrorMessage(error);
    logger.error('chatWithAssistant error:', safeMsg);
    await logGeneration(req.user?.userId || 'anonymous-chat', error.meta, {
      tripId: req.body?.tripId,
      promptType: 'concierge_chat',
    }, false, safeMsg).catch(err => logger.warn('Failed to log failed concierge telemetry:', sanitizeErrorMessage(err)));

    return res.status(500).json({ error: safeMsg || 'Failed to process concierge query.' });
  }
}

const parseReservation = async (req, res) => { res.status(200).json({}); };

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  AI BUDGET & PACKING CHECKLIST                                       ║
// ║  Grounded on admin-curated Destination.budgetInfo / checklistInfo    ║
// ╚══════════════════════════════════════════════════════════════════════╝

const crypto = require('crypto');
const { safeGet, safeSet } = require('../config/redis');

// Fetch trip + all destinations (with admin notes) and verify access
async function fetchTripForAiExtras(tripId, userId) {
  const destSelect = { id: true, name: true, budgetInfo: true, checklistInfo: true };
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      destination: { select: destSelect },
      destinations: { include: { destination: { select: destSelect } } },
    },
  });
  if (!trip) return { status: 404, error: 'Trip not found.' };
  if (trip.userId !== userId) {
    const member = await prisma.tripMember.findFirst({ where: { tripId, userId } });
    if (!member) return { status: 403, error: 'You do not have access to this trip.' };
  }
  return { trip };
}

function collectTripDestinations(trip) {
  const byId = new Map();
  if (trip.destination) byId.set(trip.destination.id, trip.destination);
  for (const link of trip.destinations || []) {
    if (link.destination) byId.set(link.destination.id, link.destination);
  }
  return [...byId.values()];
}

function getTripCalendarFacts(trip) {
  const days = Math.max(1, Math.round((new Date(trip.endDate) - new Date(trip.startDate)) / 86400000) + 1);
  const month = new Date(trip.startDate).toLocaleString('en-IN', { month: 'long' });
  return { days, month };
}

function buildAdminNotesBlock(dests, field, emptyLabel) {
  return dests
    .map(d => `- ${d.name}: ${d[field] && d[field].trim() ? d[field].trim() : emptyLabel}`)
    .join('\n');
}

function toRange(v) {
  const low = Number(v?.low);
  const high = Number(v?.high);
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  return { low: Math.max(0, Math.round(low)), high: Math.max(0, Math.round(high)) };
}

function sanitizeBudgetEstimate(content, travelerCount) {
  if (!content || !Array.isArray(content.categories)) return null;
  const categories = content.categories
    .map(c => {
      const r = toRange(c);
      return r && c?.name ? { name: String(c.name).slice(0, 60), ...r, note: c.note ? String(c.note).slice(0, 200) : '' } : null;
    })
    .filter(Boolean);
  if (!categories.length) return null;

  const summed = categories.reduce((a, c) => ({ low: a.low + c.low, high: a.high + c.high }), { low: 0, high: 0 });
  const groupTotal = toRange(content.groupTotal) || summed;
  const travelers = Math.max(1, travelerCount || 1);
  const perPersonTotal = toRange(content.perPersonTotal) || {
    low: Math.round(groupTotal.low / travelers),
    high: Math.round(groupTotal.high / travelers),
  };

  return {
    currency: 'INR',
    perPersonTotal,
    groupTotal,
    categories,
    tips: Array.isArray(content.tips) ? content.tips.slice(0, 5).map(t => String(t).slice(0, 250)) : [],
    assumptions: Array.isArray(content.assumptions) ? content.assumptions.slice(0, 4).map(a => String(a).slice(0, 200)) : [],
  };
}

// POST /ai/generate-budget  { tripId, refresh? }
async function generateTripBudget(req, res) {
  const userId = req.user.userId;
  const { tripId, refresh } = req.body || {};
  try {
    if (!tripId) return res.status(400).json({ error: 'tripId is required.' });

    const { trip, status, error } = await fetchTripForAiExtras(tripId, userId);
    if (error) return res.status(status).json({ error });

    const featureGate = await checkTripFeatureAccess(userId, tripId, 'AI Budget Planner');
    if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

    const dests = collectTripDestinations(trip);
    const { days, month } = getTripCalendarFacts(trip);
    const adminNotes = buildAdminNotesBlock(dests, 'budgetInfo', 'No curated notes — use conservative regional estimates.');

    const cacheKey = 'ai:budget:' + crypto.createHash('md5')
      .update(JSON.stringify({ tripId, days, month, tc: trip.travelerCount, style: trip.travelStyle, type: trip.travelType, notes: adminNotes }))
      .digest('hex');

    if (!refresh) {
      const cached = await safeGet(cacheKey);
      if (cached) {
        // Keep the persisted copy in sync even on cache hits
        if (cached.estimate) {
          await prisma.trip.update({
            where: { id: tripId },
            data: { aiBudgetEstimate: { ...cached.estimate, generatedAt: new Date().toISOString() } },
          }).catch(() => { });
        }
        return res.json({ ...cached, cached: true });
      }
    }

    const { callGroq, buildDnaPromptBlock } = require('../services/ai.service');
    const travelerDna = await fetchTravelerDna(userId);

    const systemPrompt = `You are a meticulous travel budget planner for trips in Northeast India. All amounts are in Indian Rupees (INR).
Respond ONLY with a valid JSON object in exactly this shape (no markdown):
{
  "currency": "INR",
  "perPersonTotal": { "low": <number>, "high": <number> },
  "groupTotal": { "low": <number>, "high": <number> },
  "categories": [ { "name": <string>, "low": <number>, "high": <number>, "note": <string> } ],
  "tips": [<string>],
  "assumptions": [<string>]
}
Rules:
- Use exactly these categories: Accommodation, Food, Local Transport, Activities & Entry Fees, Shopping & Misc.
- Category amounts are for the WHOLE GROUP for the WHOLE TRIP. groupTotal is the sum of categories; perPersonTotal = groupTotal / travelers.
- The Destination Budget Notes below are curated by local experts — treat them as ground truth for prices. Where notes are missing, use conservative regional estimates.
- Max 5 practical, destination-specific tips. Max 4 short assumptions.`;

    const userPrompt = `Trip facts:
- Destinations: ${dests.map(d => d.name).join(', ')}
- Duration: ${days} day(s), starting ${new Date(trip.startDate).toDateString()} (${month})
- Travelers: ${trip.travelerCount}
- Travel style: ${trip.travelStyle || 'Balanced'} | Travel type: ${trip.travelType || 'Adventure'}${trip.totalBudget ? `\n- The user set a target budget of INR ${trip.totalBudget} for the trip — if realistic costs exceed it, say so in a tip.` : ''}
${buildDnaPromptBlock(travelerDna)}

Destination Budget Notes (ground truth):
${adminNotes}`;

    const result = await callGroq([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ], { userId, params: { promptType: 'trip_budget', tripId } });

    const estimate = sanitizeBudgetEstimate(result.content, trip.travelerCount);
    if (!estimate) {
      await logGeneration(userId, result.meta, { promptType: 'trip_budget', tripId }, false, 'Unusable budget shape');
      return res.status(502).json({ error: 'AI returned an unusable budget. Please try again.' });
    }

    await logGeneration(userId, result.meta, { promptType: 'trip_budget', tripId });
    const payload = { estimate, meta: { model: result.meta?.model } };
    await safeSet(cacheKey, payload, 86400);
    // Persist for estimated-vs-actual tracking in the budget endpoint
    await prisma.trip.update({
      where: { id: tripId },
      data: { aiBudgetEstimate: { ...estimate, generatedAt: new Date().toISOString() } },
    }).catch(err => logger.warn('Failed to persist budget estimate:', err.message));
    return res.json(payload);
  } catch (error) {
    logger.error('generateTripBudget error:', error);
    return res.status(500).json({ error: 'Failed to generate budget estimate.' });
  }
}

const CHECKLIST_CATEGORIES = ['documents', 'clothing', 'health', 'electronics', 'gear', 'essentials'];

function sanitizeChecklistSuggestion(content) {
  if (!content || !Array.isArray(content.items)) return null;
  const seen = new Set();
  const items = [];
  for (const raw of content.items) {
    const text = typeof raw === 'string' ? raw : raw?.item;
    if (!text) continue;
    const key = String(text).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const category = CHECKLIST_CATEGORIES.includes(String(raw?.category || '').toLowerCase())
      ? String(raw.category).toLowerCase()
      : 'essentials';
    items.push({ item: String(text).trim().slice(0, 120), category });
    if (items.length >= 25) break;
  }
  if (!items.length) return null;
  return {
    items,
    notes: Array.isArray(content.notes) ? content.notes.slice(0, 3).map(n => String(n).slice(0, 250)) : [],
  };
}

// POST /ai/generate-checklist  { tripId, refresh? }
async function generateTripChecklist(req, res) {
  const userId = req.user.userId;
  const { tripId, refresh } = req.body || {};
  try {
    if (!tripId) return res.status(400).json({ error: 'tripId is required.' });

    const { trip, status, error } = await fetchTripForAiExtras(tripId, userId);
    if (error) return res.status(status).json({ error });

    const featureGate = await checkTripFeatureAccess(userId, tripId, 'AI Packing Checklist');
    if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

    const dests = collectTripDestinations(trip);
    const { days, month } = getTripCalendarFacts(trip);
    const adminNotes = buildAdminNotesBlock(dests, 'checklistInfo', 'No curated notes — rely on the season and trip type.');

    const cacheKey = 'ai:checklist:' + crypto.createHash('md5')
      .update(JSON.stringify({ tripId, days, month, tc: trip.travelerCount, style: trip.travelStyle, type: trip.travelType, notes: adminNotes }))
      .digest('hex');

    if (!refresh) {
      const cached = await safeGet(cacheKey);
      if (cached) return res.json({ ...cached, cached: true });
    }

    const { callGroq, buildDnaPromptBlock } = require('../services/ai.service');
    const travelerDna = await fetchTravelerDna(userId);

    const systemPrompt = `You are a seasoned packing expert for trips in Northeast India.
Respond ONLY with a valid JSON object in exactly this shape (no markdown):
{
  "items": [ { "item": <string>, "category": <"documents"|"clothing"|"health"|"electronics"|"gear"|"essentials"> } ],
  "notes": [<string>]
}
Rules:
- 15 to 25 concise, concrete items (e.g. "Light rain jacket", not "clothes"). No duplicates, no obvious filler like "money".
- The Destination Packing Notes below are curated by local experts — anything they mention MUST appear as items.
- Tailor to the month/season, trip length, travel type and traveler profile. Max 3 short notes (e.g. local rules, weather caveats).`;

    const userPrompt = `Trip facts:
- Destinations: ${dests.map(d => d.name).join(', ')}
- Duration: ${days} day(s), starting ${new Date(trip.startDate).toDateString()} (${month})
- Travelers: ${trip.travelerCount}
- Travel style: ${trip.travelStyle || 'Balanced'} | Travel type: ${trip.travelType || 'Adventure'}
${buildDnaPromptBlock(travelerDna)}

Destination Packing Notes (ground truth):
${adminNotes}`;

    const result = await callGroq([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ], { userId, params: { promptType: 'trip_checklist', tripId } });

    const suggestion = sanitizeChecklistSuggestion(result.content);
    if (!suggestion) {
      await logGeneration(userId, result.meta, { promptType: 'trip_checklist', tripId }, false, 'Unusable checklist shape');
      return res.status(502).json({ error: 'AI returned an unusable checklist. Please try again.' });
    }

    await logGeneration(userId, result.meta, { promptType: 'trip_checklist', tripId });
    const payload = { suggestion, meta: { model: result.meta?.model } };
    await safeSet(cacheKey, payload, 86400);
    return res.json(payload);
  } catch (error) {
    logger.error('generateTripChecklist error:', error);
    return res.status(500).json({ error: 'Failed to generate checklist.' });
  }
}

// ─── POST /ai/ask-doubt (Voyager AI — grounded travel guide) ─────────
async function askDoubt(req, res) {
  try {
    const userId = req.user?.userId;
    const { itemId, itemType, message, history } = req.body || {};

    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'message is required.' });
    }

    if (userId && (itemType === 'trip' || !itemType)) {
      const targetTripId = itemType === 'trip' ? itemId : null;
      const featureGate = await checkTripFeatureAccess(userId, targetTripId, 'Kora AI Trip Assistant');
      if (!featureGate.allowed) {
        return res.status(featureGate.status).json(featureGate.body);
      }
    }

    // ─── 0. Direct Expense Logging Handler ─────────────────────────────
    const expenseRegex = /(?:add|log|record|track|update|save|spent|paid)\s+(?:an?\s+)?(?:expense\s+(?:of\s+)?)?(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:(?:for|on|at|towards)\s+([^.\n]+?))?(?:\s+(?:under|in|category)\s+([a-zA-Z]+))?$/i;
    const directSpentRegex = /(?:spent|paid)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*(?:(?:for|on|at|towards)\s+([^.\n]+?))?$/i;
    const expMatch = message.match(expenseRegex) || message.match(directSpentRegex);

    if (expMatch && parseFloat(expMatch[1]) > 0) {
      const amount = parseFloat(expMatch[1]);
      let title = expMatch[2]?.trim() || 'Trip Expense';
      title = title.replace(/^(?:for|on|at|towards)\s+/i, '').trim() || 'Trip Expense';
      const category = normalizeExpenseCategory(title, expMatch[3]);

      let targetTrip = null;
      if (itemId && (itemType === 'trip' || !itemType)) {
        targetTrip = await prisma.trip.findFirst({ where: { id: itemId } });
      }
      if (!targetTrip && userId) {
        targetTrip = await prisma.trip.findFirst({
          where: {
            OR: [{ userId }, { members: { some: { userId } } }],
            status: { in: ['ONGOING', 'PLANNED', 'CONFIRMED'] },
          },
          orderBy: { updatedAt: 'desc' },
        });
      }

      if (targetTrip) {
        const finalUserId = userId || targetTrip.userId;
        const savedExpense = await prisma.expense.create({
          data: {
            tripId: targetTrip.id,
            userId: finalUserId,
            title,
            amount,
            category,
            date: new Date(),
            currency: 'INR',
          }
        });

        return res.status(200).json({
          answer: `Recorded ₹${amount.toLocaleString('en-IN')} for **${title}** under **${category}** in your trip expenses! 💸\n\n• **Amount**: ₹${amount.toLocaleString('en-IN')}\n• **Trip**: ${targetTrip.title}\n• **Category**: ${category}\n\nYour trip Expense Tracker & balances have been updated instantly. Would you like to log anything else or check your trip budget?`,
          expenseRecorded: {
            id: savedExpense.id,
            title: savedExpense.title,
            amount: savedExpense.amount,
            category: savedExpense.category,
            tripTitle: targetTrip.title,
            tripId: targetTrip.id,
          },
          source: 'kora_expense_action',
        });
      }
    }

    // ─── 0. Direct Travel Journal / Note Handler ───────────────────────
    const journalRegex = /(?:add\s+(?:a\s+)?(?:to\s+)?journal|journal\s*(?:entry|note)?|write\s+(?:a\s+)?note|trip\s+note|remember\s+this|log\s+memory)[\s:]+(.*)/i;
    const jMatch = message.match(journalRegex);

    if (jMatch && jMatch[1]?.trim()) {
      const content = jMatch[1].trim();
      const mood = detectJournalMood(content);

      let targetTrip = null;
      if (itemId && (itemType === 'trip' || !itemType)) {
        targetTrip = await prisma.trip.findFirst({ where: { id: itemId } });
      }
      if (!targetTrip && userId) {
        targetTrip = await prisma.trip.findFirst({
          where: {
            OR: [{ userId }, { members: { some: { userId } } }],
            status: { in: ['ONGOING', 'PLANNED', 'CONFIRMED'] },
          },
          orderBy: { updatedAt: 'desc' },
        });
      }

      if (targetTrip) {
        const finalUserId = userId || targetTrip.userId;
        const savedNote = await prisma.tripNote.create({
          data: {
            tripId: targetTrip.id,
            userId: finalUserId,
            content,
            mood,
            dayNumber: 1,
          }
        });

        return res.status(200).json({
          answer: `Added to your travel journal! 📝✨\n\n"${content}"\n\n• **Trip**: ${targetTrip.title}\n• **Vibe**: ${mood}\n\nYour reflection is saved in your trip memories!`,
          journalRecorded: {
            id: savedNote.id,
            content: savedNote.content,
            mood: savedNote.mood,
            tripTitle: targetTrip.title,
            tripId: targetTrip.id,
          },
          source: 'kora_journal_action',
        });
      }
    }

    const { callGroq, buildDnaPromptBlock } = require('../services/ai.service');
    const travelerDna = await fetchTravelerDna(userId);

    let contextTitle = '';
    let contextData = {};
    let fallbackAnswer = '';

    // 1. TRIP Context
    if (itemType === 'trip' || !itemType) {
      const trip = await prisma.trip.findFirst({
        where: { id: itemId },
        include: {
          destination: {
            select: { id: true, name: true, state: { select: { name: true } }, description: true, hubInfo: true, budgetInfo: true, checklistInfo: true }
          },
          destinations: {
            include: { destination: { select: { id: true, name: true } } }
          },
          itineraryDays: {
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
                }
              }
            }
          },
          tripDays: {
            orderBy: { dayNumber: 'asc' },
            include: {
              itineraryItems: {
                orderBy: { orderIndex: 'asc' },
                include: { travelSpot: true, activity: true }
              }
            }
          }
        }
      });

      if (trip) {
        contextTitle = `Trip: ${trip.title} in ${trip.destination?.name || 'Multiple Destinations'}`;
        
        // Assemble unified days plan from either model
        const daysPlan = [];
        if (trip.tripDays && trip.tripDays.length > 0) {
          for (const td of trip.tripDays) {
            const stops = (td.itineraryItems || []).map(item => {
              const spot = item.travelSpot;
              return {
                title: spot?.name || item.activity?.name || 'Stop',
                type: spot?.type || (item.activity ? 'ACTIVITY' : 'SPOT'),
                startTime: item.startTime || null,
                endTime: item.endTime || null,
                notes: item.notes || null,
                openingTime: spot?.openingTime,
                closingTime: spot?.closingTime,
                entryFee: spot?.entryFee,
                travelTips: spot?.travelTips,
              };
            });
            daysPlan.push({ dayNumber: td.dayNumber, date: td.date, stops });
          }
        } else if (trip.itineraryDays && trip.itineraryDays.length > 0) {
          for (const iday of trip.itineraryDays) {
            const stops = [];
            for (const slot of iday.newSlots || []) {
              for (const b of slot.blocks || []) {
                stops.push({
                  title: b.title,
                  slot: slot.slotType,
                  type: b.blockType,
                  startTime: b.startTime,
                  endTime: b.endTime,
                  description: b.description,
                  openingTime: b.spot?.openingTime,
                  closingTime: b.spot?.closingTime,
                  entryFee: b.spot?.entryFee,
                  travelTips: b.spot?.travelTips,
                });
              }
            }
            daysPlan.push({ dayNumber: iday.dayNumber, date: iday.date, stops });
          }
        }

        // Fetch candidate database spots in destination for suggestions / offbeat queries
        const destId = trip.destinationId || trip.destinations?.[0]?.destinationId || trip.itineraryDays?.[0]?.destinationId;
        const candidateSpots = destId
          ? await prisma.travelSpot.findMany({
              where: { destinationId: destId },
              select: {
                id: true,
                name: true,
                type: true,
                uniqueness: true,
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

        contextData = {
          tripId: trip.id,
          title: trip.title,
          destination: trip.destination?.name,
          state: trip.destination?.state?.name,
          durationDays: daysPlan.length,
          startDate: trip.startDate,
          endDate: trip.endDate,
          travelStyle: trip.travelStyle,
          travelType: trip.travelType,
          travelerCount: trip.travelerCount,
          daysPlan,
          destinationHighlights: {
            description: trip.destination?.description,
            hubInfo: trip.destination?.hubInfo,
            budgetInfo: trip.destination?.budgetInfo,
            checklistInfo: trip.destination?.checklistInfo,
          },
          candidateSpotsInDestination: candidateSpots,
        };

        fallbackAnswer = `Here is your trip summary for **${trip.title}** (${trip.destination?.name || 'your destination'}):\n\n` +
          `• **Duration**: ${daysPlan.length} day(s)\n` +
          `• **Pace**: ${trip.travelStyle || 'Balanced'} | **Style**: ${trip.travelType || 'Backpacking'}\n` +
          `• **Key Stops**: ${daysPlan.flatMap(d => d.stops.map(s => s.title)).slice(0, 8).join(', ') || 'No stops added yet'}`;
      }
    }

    // 2. SPOT Context
    else if (itemType === 'spot') {
      const spot = await prisma.travelSpot.findFirst({
        where: { OR: [{ id: itemId }, { slug: itemId }] },
        include: {
          destination: { select: { name: true, state: { select: { name: true } } } },
          activities: { take: 5, select: { id: true, title: true, pricePerPerson: true, durationMinutes: true, difficulty: true } },
          spotReviews: {
            take: 3,
            select: { rating: true, text: true, user: { select: { fullName: true } } }
          },
        },
      });

      if (spot) {
        contextTitle = `Travel Spot: ${spot.name} in ${spot.destination?.name}`;
        contextData = {
          id: spot.id,
          name: spot.name,
          type: spot.type,
          destination: spot.destination?.name,
          state: spot.destination?.state?.name,
          description: spot.description,
          aiSummary: spot.aiSummary,
          travelTips: spot.travelTips,
          moneySavingTip: spot.moneySavingTip,
          scamWarning: spot.scamWarning,
          localTransportInfo: spot.localTransportInfo,
          openingTime: spot.openingTime,
          closingTime: spot.closingTime,
          closedDays: spot.closedDays,
          entryFee: spot.entryFee,
          physicalEffort: spot.physicalEffort,
          mentalEffort: spot.mentalEffort,
          visitDurationMinutes: spot.visitDurationMinutes,
          recommendedVisitSlot: spot.recommendedVisitSlot,
          bestMonths: spot.bestMonths,
          tags: spot.tags,
          activities: spot.activities,
          reviews: (spot.spotReviews || []).map(r => ({
            rating: r.rating,
            comment: r.text,
            author: r.user?.fullName
          })),
        };

        fallbackAnswer = `**${spot.name}** (${spot.destination?.name || ''}):\n\n` +
          (spot.aiSummary ? `${spot.aiSummary}\n\n` : '') +
          `• **Timings**: ${spot.openingTime || 'N/A'} - ${spot.closingTime || 'N/A'}\n` +
          `• **Entry Fee**: ${spot.entryFee ? `₹${spot.entryFee}` : 'Free'}\n` +
          `• **Local Tip**: ${spot.travelTips || 'Visit early to avoid crowds and get the best lighting.'}`;
      }
    }

    // 3. ACTIVITY Context
    else if (itemType === 'activity') {
      const activity = await prisma.activity.findFirst({
        where: { id: itemId },
        include: {
          travelSpot: { select: { name: true, destination: { select: { name: true } } } },
        },
      });

      if (activity) {
        const actTitle = activity.title || 'Travel Activity';
        const actPrice = activity.pricePerPerson ?? 0;
        contextTitle = `Activity: ${actTitle}`;
        contextData = {
          title: actTitle,
          description: activity.description,
          pricePerPerson: actPrice,
          durationMinutes: activity.durationMinutes,
          difficulty: activity.difficulty,
          isBookable: activity.isBookable,
          location: activity.travelSpot?.name,
          destination: activity.travelSpot?.destination?.name,
        };

        fallbackAnswer = `**${actTitle}**:\n\n` +
          `${activity.description || 'Exciting travel activity'}\n\n` +
          `• **Duration**: ${activity.durationMinutes || 60} minutes\n` +
          `• **Difficulty**: ${activity.difficulty || 'Easy'}\n` +
          `• **Price**: ₹${actPrice}`;
      }
    }

    // 4. GENERAL / CATALOG Context (Database Grounded)
    if (!contextTitle) {
      // Find user active trips
      const userTrips = userId
        ? await prisma.trip.findMany({
            where: {
              userId,
              status: { in: ['PLANNED', 'CONFIRMED', 'DRAFT', 'ONGOING'] }
            },
            select: {
              id: true,
              title: true,
              status: true,
              startDate: true,
              endDate: true,
              destination: { select: { name: true } },
            },
            take: 3,
            orderBy: { updatedAt: 'desc' }
          })
        : [];

      // Verified destinations in database
      const verifiedDestinations = await prisma.destination.findMany({
        select: {
          id: true,
          name: true,
          avgDays: true,
          description: true,
          hubInfo: true,
          state: { select: { name: true } },
        },
        take: 15,
        orderBy: { priorityScore: 'desc' }
      });

      const lowerMsg = (message || '').toLowerCase();
      const matchedDest = verifiedDestinations.find(d => 
        lowerMsg.includes(d.name.toLowerCase()) || 
        (d.state?.name && lowerMsg.includes(d.state.name.toLowerCase()))
      );

      let matchedSpots = [];
      let matchedActivities = [];

      if (matchedDest) {
        matchedSpots = await prisma.travelSpot.findMany({
          where: { destinationId: matchedDest.id },
          select: {
            id: true,
            name: true,
            type: true,
            aiSummary: true,
            travelTips: true,
            moneySavingTip: true,
            scamWarning: true,
            entryFee: true,
            openingTime: true,
            closingTime: true,
            bestMonths: true,
            tags: true,
          },
          take: 10,
          orderBy: { priorityScore: 'desc' }
        });

        matchedActivities = await prisma.activity.findMany({
          where: {
            travelSpot: { destinationId: matchedDest.id },
            isBookable: true,
          },
          select: {
            id: true,
            name: true,
            price: true,
            durationMinutes: true,
            difficulty: true,
            travelSpot: { select: { name: true } }
          },
          take: 6,
        });
      } else {
        const words = lowerMsg.replace(/[^a-zA-Z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 3 && !['what', 'where', 'when', 'which', 'about', 'recommend', 'could', 'would', 'should', 'there', 'their', 'trip', 'travel', 'plan'].includes(w));
        
        if (words.length > 0) {
          matchedSpots = await prisma.travelSpot.findMany({
            where: {
              OR: words.slice(0, 3).map(w => ({
                OR: [
                  { name: { contains: w, mode: 'insensitive' } },
                  { description: { contains: w, mode: 'insensitive' } },
                  { aiSummary: { contains: w, mode: 'insensitive' } },
                  { destination: { name: { contains: w, mode: 'insensitive' } } }
                ]
              }))
            },
            select: {
              id: true,
              name: true,
              type: true,
              aiSummary: true,
              travelTips: true,
              entryFee: true,
              openingTime: true,
              closingTime: true,
              tags: true,
              destination: { select: { name: true, state: { select: { name: true } } } }
            },
            take: 8,
            orderBy: { priorityScore: 'desc' }
          });
        }

        if (matchedSpots.length === 0) {
          matchedSpots = await prisma.travelSpot.findMany({
            take: 8,
            orderBy: { priorityScore: 'desc' },
            select: {
              id: true,
              name: true,
              type: true,
              aiSummary: true,
              travelTips: true,
              entryFee: true,
              tags: true,
              destination: { select: { name: true, state: { select: { name: true } } } }
            }
          });
        }
      }

      // Vehicles / rentals
      let vehicles = [];
      try {
        vehicles = await prisma.vehicleModel.findMany({
          take: 6,
          select: {
            id: true,
            name: true,
            type: true,
            listings: {
              select: { pricePerDay: true, provider: { select: { name: true, city: true } } },
              take: 2,
            }
          }
        });
      } catch {
        // non-blocking
      }
      if (!vehicles || vehicles.length === 0) {
        vehicles = [
          { name: 'Royal Enfield Himalayan 450', type: 'RENTAL_BIKE', startingPrice: '₹1,200/day' },
          { name: 'Royal Enfield Classic 350', type: 'RENTAL_BIKE', startingPrice: '₹900/day' },
          { name: 'Honda Activa 6G Scooter', type: 'RENTAL_BIKE', startingPrice: '₹600/day' },
          { name: 'Toyota Innova Crysta (Private Cab with Driver)', type: 'CAB', startingPrice: '₹3,500/day' },
          { name: 'Maruti Swift Dzire (Private Cab with Driver)', type: 'CAB', startingPrice: '₹2,500/day' }
        ];
      }

      contextTitle = matchedDest ? `Destination: ${matchedDest.name} (${matchedDest.state?.name || ''})` : 'Travenic Verified Travel Database';
      contextData = {
        userActiveTrips: userTrips.map(t => ({
          title: t.title,
          status: t.status,
          destination: t.destination?.name,
          dates: `${t.startDate ? new Date(t.startDate).toDateString() : ''} - ${t.endDate ? new Date(t.endDate).toDateString() : ''}`,
        })),
        verifiedDestinations: verifiedDestinations.map(d => `${d.name} (${d.state?.name || 'India'})`),
        targetDestinationDetails: matchedDest ? {
          name: matchedDest.name,
          state: matchedDest.state?.name,
          avgDays: matchedDest.avgDays,
          description: matchedDest.description,
          hubInfo: matchedDest.hubInfo,
        } : null,
        candidateSpotsFromDatabase: matchedSpots.map(s => ({
          name: s.name,
          destination: s.destination?.name || matchedDest?.name,
          type: s.type,
          summary: s.aiSummary,
          tips: s.travelTips,
          entryFee: s.entryFee ? `₹${s.entryFee}` : 'Free',
          timings: s.openingTime && s.closingTime ? `${s.openingTime} - ${s.closingTime}` : undefined,
        })),
        bookableActivitiesFromDatabase: matchedActivities.map(a => ({
          title: a.name,
          price: `₹${a.price}/person`,
          duration: `${a.durationMinutes} mins`,
          difficulty: a.difficulty,
          spot: a.travelSpot?.name,
        })),
        verifiedMarketplaceFleet: vehicles.map(v => ({
          model: v.name,
          category: v.type === 'CAB' ? 'Private Mountain Cab with Driver' : 'Rental Motorcycle / Scooter',
          rate: v.startingPrice || (v.listings?.[0]?.pricePerDay ? `₹${v.listings[0].pricePerDay}/day` : '₹600 - ₹1,200/day'),
        }))
      };

      fallbackAnswer = matchedDest
        ? `**${matchedDest.name}** is a verified destination on Travenic! Check out top spots like ${matchedSpots.slice(0, 3).map(s => s.name).join(', ') || 'our curated viewpoints and trails'}.`
        : `Travenic has verified coverage across destinations including ${verifiedDestinations.slice(0, 4).map(d => d.name).join(', ')}. Ask me about itineraries, spots, or booking bikes and cabs!`;
    }

    // Call Groq with Kora persona
    const systemPrompt = `You are Kora, the street-smart, friendly, and deeply knowledgeable travel companion of Travenic.
You provide rich, practical, actionable travel advice, local hacks, schedule summaries, gap analysis, and recommendations.
Format your response with clean Markdown (bolding, bullet points where appropriate). Keep it energetic, concise, and helpful.

STRICT DATABASE GROUNDING & POLICIES:
1. 100% GROUNDED IN TRAVENIC DATABASE: You MUST stick strictly to Travenic's verified database and active trip facts provided in the context. Never invent unverified attractions, fake homestays, non-existent spots, or services that are not in Travenic's database.
2. OUT-OF-COVERAGE DESTINATIONS: If the traveler asks about places, international locations, or cities NOT in Travenic's verified database:
   - Answer smartly and honestly: state clearly that Travenic specializes in verified destinations (mention 3-4 covered destinations like Meghalaya, Shillong, Tawang, Kaziranga, Guwahati, etc.).
   - Invite them to explore one of Travenic's covered destinations or let them know new regions are actively being added.
3. ZERO 3RD-PARTY COMPETITOR WEBSITES: NEVER mention, cite, recommend, or refer to ANY third-party external booking platforms or competitor apps (e.g., NEVER mention Zoomcar, Royal Brothers, MakeMyTrip, Drivezy, Goibibo, Booking.com, Agoda, Ola, Uber, Airbnb, etc.). Doing so is strictly forbidden.
4. TRAVENIC NATIVE MARKETPLACE: Travenic operates its own native, verified Marketplace for:
   - Bike rentals (Royal Enfield Himalayan 450, Classic 350, Honda Activa 6G)
   - Private mountain cabs with verified local drivers (Innova Crysta, Swift Dzire)
   - Verified stays and backpacker hostels
   - Curated adventure activities, treks, river rafting, and guided tours
5. When the traveler asks about renting a bike, hiring a cab, booking a stay, or booking an activity:
   - Tell them they can book verified options directly right inside Travenic!
   - Ask them: which active trip or city is this for? (e.g., Guwahati, Shillong, Tawang, Kaziranga).
   - Quote the verified database options with rates from the context and assure them of instant booking without third parties.
6. ANSWER FORMAT RULES (SIMPLE, USER-FRIENDLY & CLEAN):
   - Keep answers brief, modern, and easy to read on mobile screens (2 to 4 short bullet points or sentences max).
   - Structure with friendly emojis (e.g. 📍 for spots, 💰 for prices, 🍽️ for food, 📝 for journal, 💸 for expenses).
   - NEVER use markdown blockquotes (do NOT use ">" characters).
   - NEVER output markdown tables, raw code, or multi-nested bullet points.
   - End with one short, friendly follow-up question.
Respond with a JSON object: { "answer": "<your response in markdown>" }`;

    const userPrompt = `Context (${contextTitle}):
${JSON.stringify(contextData, null, 2)}
${buildDnaPromptBlock(travelerDna)}

Conversation History:
${(Array.isArray(history) ? history.slice(-6) : []).map(h => `${h.sender === 'user' ? 'Traveler' : 'Kora'}: ${h.text}`).join('\n')}

Traveler: ${message}`;

    try {
      const { content } = await callGroq([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ], { userId, params: { promptType: 'kora_chat', itemId, itemType } });

      const finalAnswer = typeof content === 'object' ? (content?.answer || content?.text || content?.response) : content;
      return res.status(200).json({
        answer: finalAnswer || fallbackAnswer || "Here's what I know about this: feel free to ask for specific timings, local tips, or packing suggestions!",
        source: 'voyager',
      });
    } catch (llmErr) {
      logger.warn('Voyager LLM call failed, using database-grounded fallback:', llmErr.message);
      return res.status(200).json({
        answer: fallbackAnswer || "I'm your Voyager travel guide! Ask me about your itinerary timings, best spots, local food, or schedule gaps.",
        source: 'db_fallback',
      });
    }
  } catch (error) {
    logger.error('askDoubt controller error:', error);
    return res.status(500).json({ error: 'Failed to process travel question.' });
  }
}

// POST /ai/voice-transcribe — Ultra-fast Groq Whisper speech-to-text
async function transcribeVoiceAudio(req, res) {
  try {
    const { audioBase64, mimeType, prompt } = req.body || {};

    if (!audioBase64) {
      return res.status(400).json({ error: 'audioBase64 payload is required.' });
    }

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: 'Voice recognition service is not configured.' });
    }

    const buffer = Buffer.from(audioBase64, 'base64');
    const extension = mimeType?.includes('wav') ? 'wav' : mimeType?.includes('mp3') ? 'mp3' : 'm4a';
    const blob = new Blob([buffer], { type: mimeType || 'audio/m4a' });

    const formData = new FormData();
    formData.append('file', blob, `voice_command.${extension}`);
    formData.append('model', 'whisper-large-v3-turbo');
    formData.append('language', 'en');
    formData.append('temperature', '0');
    formData.append(
      'prompt',
      prompt || 'Travenic AI travel assistant. Voice commands for expense, food, lunch, dinner, fuel, taxi, bike rental, stay, hotel, Shillong, Guwahati, Cherrapunji, Tawang, Meghalaya, schedule, booking, journal note.'
    );

    const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    });

    if (!groqRes.ok) {
      const errBody = await groqRes.text();
      logger.error('Groq Whisper error response:', errBody);
      return res.status(502).json({ error: 'Failed to transcribe audio recording.' });
    }

    const data = await groqRes.json();
    return res.status(200).json({
      text: (data.text || '').trim(),
      language: data.language || 'en',
    });
  } catch (error) {
    logger.error('transcribeVoiceAudio error:', error);
    return res.status(500).json({ error: 'Voice transcription failed.' });
  }
}

module.exports = {
  parseReservation,
  generateItinerary,
  streamItinerary,
  saveItinerary,
  chatWithAssistant,
  askDoubt,
  generateTripBudget,
  generateTripChecklist,
  transcribeVoiceAudio,
};
