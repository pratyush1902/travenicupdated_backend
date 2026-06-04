const prisma = require('../config/database');
const { generateSmartItinerary, generateMultiDestItinerary, generateItineraryStream, generateCircuitItinerary, generateCircuitItineraryStream } = require('../services/ai.service');
const logger = require('../utils/logger');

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
    mapping[s.name.toLowerCase().trim()] = s;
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
          const matchedSpot = mapping[spotName.toLowerCase().trim()];
          return {
            id: matchedSpot?.id || null,
            name: matchedSpot?.name || spotName,
            latitude: matchedSpot?.latitude || null,
            longitude: matchedSpot?.longitude || null,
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
          const matchedSpot = mapping[spotName.toLowerCase().trim()];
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
    const { circuitId, destinationId, destinationIds, tripLength, travelStyle, travelType, startDate, travelerCount } = req.body;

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
          tags: true,
          aiSummary: true,
          destinationId: true,
          latitude: true,
          longitude: true,
          physicalEffort: true,
          mentalEffort: true,
          popularity: true,
          reviewScore: true,
          uniqueness: true,
        },
        orderBy: { priorityScore: 'desc' },
      });

      if (allSpots.length === 0) {
        return res.status(404).json({ error: 'No travel spots found for this circuit\'s destinations.' });
      }

      const spotsByDest = {};
      for (const spot of allSpots) {
        if (!spotsByDest[spot.destinationId]) spotsByDest[spot.destinationId] = [];
        spotsByDest[spot.destinationId].push(spot);
      }

      result = await generateCircuitItinerary({
        tripLength,
        travelStyle,
        travelType,
        circuit,
        spotsByDest,
        startDate,
        travelerCount,
        userId: req.user?.userId,
      });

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
          tags: true,
          aiSummary: true,
          destinationId: true,
          latitude: true,
          longitude: true,
          physicalEffort: true,
          mentalEffort: true,
          popularity: true,
          reviewScore: true,
          uniqueness: true,
        },
        orderBy: { priorityScore: 'desc' },
      });

      if (allSpots.length === 0) {
        return res.status(404).json({ error: 'No travel spots found for these destinations.' });
      }

      if (isMultiDest) {
        // Tier 2: Multi-destination
        const spotsByDest = {};
        for (const spot of allSpots) {
          if (!spotsByDest[spot.destinationId]) spotsByDest[spot.destinationId] = [];
          spotsByDest[spot.destinationId].push(spot);
        }

        result = await generateMultiDestItinerary({
          tripLength,
          travelStyle,
          travelType,
          destinations,
          spotsByDest,
          startDate,
          travelerCount,
          userId: req.user?.userId,
        });
      } else {
        // Tier 1: Single destination
        result = await generateSmartItinerary({
          tripLength,
          travelStyle,
          travelType,
          spots: allSpots,
          startDate,
          travelerCount,
          userId: req.user?.userId,
        });
      }
    }

    // Map spot names back to IDs
    const formattedItinerary = result.itinerary
      ? mapSpotsToIds(result.itinerary.slice(0, tripLength), allSpots)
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
      }).catch(() => {});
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
  try {
    const { circuitId, destinationId, destinationIds, tripLength, travelStyle, travelType, startDate, travelerCount } = req.query;
    logger.info(`StreamItinerary requested: circuitId=${circuitId}, destId=${destinationId}, destIds=${destinationIds}, tripLength=${tripLength}`);

    const parsedTripLength = parseInt(tripLength);
    if (!parsedTripLength || !travelStyle || !travelType) {
      return res.status(400).json({ error: 'Missing required query params' });
    }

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
          tags: true,
          aiSummary: true,
          destinationId: true,
          latitude: true,
          longitude: true,
          physicalEffort: true,
          mentalEffort: true,
          popularity: true,
          reviewScore: true,
          uniqueness: true,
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
          tags: true,
          aiSummary: true,
          destinationId: true,
          latitude: true,
          longitude: true,
          physicalEffort: true,
          mentalEffort: true,
          popularity: true,
          reviewScore: true,
          uniqueness: true,
        },
        orderBy: { priorityScore: 'desc' },
      });

      if (allSpots.length === 0) {
        logger.warn(`No spots found for destinations: ${destIdList.join(', ')}`);
        return res.status(404).json({ error: 'No spots found' });
      }
    }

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
        travelerCount: parseInt(travelerCount) || 1,
        userId: req.user?.userId,
      }, (event, data) => {
        if (event === 'chunk') {
          res.write(`event: chunk\ndata: ${JSON.stringify({ delta: data })}\n\n`);
        } else {
          let eventData = data;
          if (event === 'day_ready' || (event && event.toUpperCase().startsWith('DAY_') && event.toUpperCase().endsWith('_READY'))) {
            try {
              eventData = mapSpotsToIds([data], allSpots)[0];
            } catch (err) {
              logger.warn('Failed to map spots to IDs during stream:', err.message);
            }
          }
          res.write(`event: ${event}\ndata: ${JSON.stringify(eventData)}\n\n`);
        }
      });
    } else {
      const isMultiDest = destIdList.length > 1;

      // Build params
      const streamParams = {
        tripLength: parsedTripLength,
        travelStyle,
        travelType,
        startDate,
        travelerCount: parseInt(travelerCount) || 1,
        userId: req.user?.userId,
        isMultiDest,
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
      result = await generateItineraryStream(streamParams, (event, data) => {
        if (event === 'chunk') {
          res.write(`event: chunk\ndata: ${JSON.stringify({ delta: data })}\n\n`);
        } else {
          let eventData = data;
          if (event === 'day_ready' || (event && event.toUpperCase().startsWith('DAY_') && event.toUpperCase().endsWith('_READY'))) {
            try {
              eventData = mapSpotsToIds([data], allSpots)[0];
            } catch (err) {
              logger.warn('Failed to map spots to IDs during stream:', err.message);
            }
          }
          res.write(`event: ${event}\ndata: ${JSON.stringify(eventData)}\n\n`);
        }
      });
    }

    // Map spot names to IDs
    const formattedItinerary = result.itinerary
      ? mapSpotsToIds(result.itinerary.slice(0, parsedTripLength), allSpots)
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
      }).catch(() => {});
    }

  } catch (error) {
    logger.error('streamItinerary error:', error);
    if (heartbeat) clearInterval(heartbeat);

    // Try sending error via SSE if headers were already sent
    if (res.headersSent) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: error.message })}\n\n`);
      res.end();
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

async function askDoubt(req, res) {
  try {
    const { itemId, itemType, message, history } = req.body;

    if (!itemId || !itemType || !message) {
      return res.status(400).json({ error: 'Missing required fields: itemId, itemType, message.' });
    }

    const { callGroq } = require('../services/ai.service');

    let systemPrompt = '';

    if (itemType === 'spot') {
      const spot = await prisma.travelSpot.findUnique({
        where: { id: itemId },
        include: { destination: true, activities: true }
      });

      if (!spot) {
        return res.status(404).json({ error: 'Spot not found.' });
      }

      systemPrompt = `You are a street-smart local guide and backpacker friend.
Your goal is to answer the user's questions or doubts about the travel spot: "${spot.name}".

Context details of the spot:
- Description: ${spot.description || "N/A"}
- Location: ${spot.destination?.name || "N/A"}, India
- Entry Fee: ₹${spot.entryFee || "Free"}
- Opening Hours: ${spot.openingTime ? `${spot.openingTime} - ${spot.closingTime}` : "Open 24/7"}
- Best months to visit: ${spot.bestMonths || "N/A"}
- Visit Duration: ${spot.visitDurationMinutes} mins
- Difficulty Level: ${spot.difficultyLevel || "easy"}
- Physical Effort: ${spot.physicalEffort}/10, Mental Effort: ${spot.mentalEffort}/10
- Local Transport Info: ${spot.localTransportInfo || "N/A"}
- Travel Tips: ${spot.travelTips || "N/A"}
- Money Saving Tip: ${spot.moneySavingTip || "N/A"}
- Scam Warning: ${spot.scamWarning || "None reported"}
- Activities available: ${spot.activities?.map(a => `${a.name} (Price: ₹${a.price})`).join(', ') || "None"}

Rules:
1. Be extremely helpful, friendly, and street-smart. Talk like an experienced backpacker friend.
2. Rely strictly on the context provided above. If they ask a question that is not covered by the context, use your general knowledge of the area but make it clear that it's a general tip.
3. Keep your answers clear, concise, and structured. Use bullet points if listing steps or tips.
4. Try to keep answers under 4 sentences unless a detailed explanation is requested.
5. You MUST respond ONLY with a valid JSON object containing a single key "answer" whose value is your text response. Do not wrap it in markdown block. Example: { "answer": "Yes, it is open..." }`;

    } else if (itemType === 'activity') {
      const activity = await prisma.activity.findUnique({
        where: { id: itemId },
        include: {
          travelSpot: {
            include: { destination: true }
          }
        }
      });

      if (!activity) {
        return res.status(404).json({ error: 'Activity not found.' });
      }

      systemPrompt = `You are a street-smart local guide and backpacker friend.
Your goal is to answer the user's questions or doubts about the activity: "${activity.name}".

Context details of the activity:
- Description: ${activity.description || "N/A"}
- Price per person: ₹${activity.price || "N/A"}
- Duration: ${activity.durationMinutes} mins
- Difficulty: ${activity.difficulty || "Moderate"}
- Location: Located at "${activity.travelSpot?.name || "N/A"}" in ${activity.travelSpot?.destination?.name || "N/A"}
- Booking status: ${activity.isBookable ? "Bookable through Travenic" : "Not bookable directly"}
- Parent Spot Travel Tips: ${activity.travelSpot?.travelTips || "N/A"}
- Parent Spot Scam Warning: ${activity.travelSpot?.scamWarning || "None reported"}

Rules:
1. Be extremely helpful, friendly, and street-smart. Talk like an experienced backpacker friend.
2. Rely strictly on the context provided. Use general knowledge only when context is missing, specifying it's general advice.
3. Keep answers clear, concise, and under 4 sentences unless a detailed explanation is requested.
4. You MUST respond ONLY with a valid JSON object containing a single key "answer" whose value is your text response. Do not wrap it in markdown block. Example: { "answer": "Yes, it is open..." }`;

    } else if (itemType === 'trip') {
      const trip = await prisma.trip.findUnique({
        where: { id: itemId },
        include: {
          destination: true,
          destinations: { include: { destination: true } },
          tripDays: {
            orderBy: { dayNumber: 'asc' },
            include: {
              itineraryItems: {
                orderBy: { orderIndex: 'asc' },
                include: { travelSpot: true, activity: true }
              }
            }
          },
          itineraryDays: {
            include: {
              newSlots: {
                orderBy: { position: 'asc' },
                include: {
                  blocks: {
                    orderBy: { orderIndex: 'asc' },
                    include: { spot: true }
                  }
                }
              },
              slots: {
                orderBy: { startTime: 'asc' },
                include: {
                  spots: {
                    orderBy: { visitOrder: 'asc' },
                    include: { spot: true }
                  }
                }
              }
            }
          },
          startDetails: true,
          endDetails: true
        }
      });

      if (!trip) {
        return res.status(404).json({ error: 'Trip not found.' });
      }

      let itineraryDescription = '';
      if (trip.tripDays && trip.tripDays.length > 0) {
        trip.tripDays.forEach(day => {
          itineraryDescription += `\nDay ${day.dayNumber} (${new Date(day.date).toDateString()}):\n`;
          
          const itDay = trip.itineraryDays?.find(id => id.dayNumber === day.dayNumber);
          if (itDay && itDay.newSlots && itDay.newSlots.length > 0) {
            itDay.newSlots.forEach(slot => {
              const spotsList = slot.blocks
                ?.filter(b => b.blockType === 'SPOT')
                ?.map(b => b.spot?.name)
                ?.join(', ');
              if (spotsList) {
                itineraryDescription += `- ${slot.slotType} slot: Visit ${spotsList}\n`;
              }
            });
          } else if (itDay && itDay.slots && itDay.slots.length > 0) {
            itDay.slots.forEach(slot => {
              const spotsList = slot.spots?.map(s => s.spot?.name).join(', ');
              if (spotsList) {
                itineraryDescription += `- ${slot.slotType} slot: Visit ${spotsList}\n`;
              }
            });
          } else if (day.itineraryItems && day.itineraryItems.length > 0) {
            day.itineraryItems.forEach(item => {
              const name = item.travelSpot?.name || item.activity?.title || 'Unknown item';
              itineraryDescription += `- ${item.startTime || ''} to ${item.endTime || ''}: ${name}\n`;
            });
          } else {
            itineraryDescription += `- No activities planned yet.\n`;
          }
        });
      }

      systemPrompt = `You are a street-smart local guide and backpacker friend.
Your goal is to answer the user's questions or doubts about their custom travel itinerary: "${trip.title}".

Context details of the trip:
- Primary Destination: ${trip.destination?.name || "N/A"}
- All Destinations: ${trip.destinations?.map(d => d.destination?.name).join(' → ') || trip.destination?.name || "N/A"}
- Start Date: ${trip.startDate ? new Date(trip.startDate).toDateString() : "N/A"}
- End Date: ${trip.endDate ? new Date(trip.endDate).toDateString() : "N/A"}
- Traveler Count: ${trip.travelerCount} travelers
- Travel Style: ${trip.travelStyle || "Balanced"}
- Travel Type: ${trip.travelType || "Adventure"}
- Status: ${trip.status}
- Arrival Info: ${trip.startDetails ? `${trip.startDetails.mode} arriving at ${trip.startDetails.arrivalTime} from ${trip.startDetails.fromLocation}` : "N/A"}
- Return Info: ${trip.endDetails ? `${trip.endDetails.mode} departing at ${trip.endDetails.departureTime} to ${trip.endDetails.toLocation}` : "N/A"}

Current Planned Itinerary Route:${itineraryDescription}

Rules:
1. Be extremely helpful, friendly, and street-smart. Talk like an experienced backpacker friend.
2. Rely strictly on the itinerary details and destinations listed above. If they ask about spots not in their itinerary but in the destinations, feel free to give recommendations!
3. Keep your answers clear, concise, and structured. Use bullet points if listing options, routes, or recommendations.
4. Try to keep answers under 4 sentences unless a detailed explanation is requested.
5. You MUST respond ONLY with a valid JSON object containing a single key "answer" whose value is your text response. Do not wrap it in markdown block. Example: { "answer": "Yes, on Day 2 you are visiting..." }`;

    } else {
      return res.status(400).json({ error: 'Invalid itemType. Must be "spot", "activity", or "trip".' });
    }

    const messages = [
      { role: 'system', content: systemPrompt }
    ];

    if (Array.isArray(history)) {
      history.forEach(msg => {
        messages.push({
          role: msg.sender === 'user' ? 'user' : 'assistant',
          content: msg.text
        });
      });
    }

    messages.push({ role: 'user', content: message });

    const result = await callGroq(messages, { userId: req.user?.userId });

    // Log telemetry of chatbot query
    await logGeneration(req.user?.userId || 'anonymous-chat', result.meta, {
      itemId,
      itemType,
      message,
      promptType: 'chat_doubt'
    }, true).catch(err => logger.warn('Failed to log chatbot query:', err.message));
    
    return res.status(200).json({
      answer: result.content?.answer || 'Sorry, I couldn\'t process that question.'
    });

  } catch (error) {
    logger.error('askDoubt error:', error);
    // Log failure telemetry of chatbot query
    await logGeneration(req.user?.userId || 'anonymous-chat', error.meta, {
      itemId,
      itemType,
      message,
      promptType: 'chat_doubt'
    }, false, error.message).catch(err => logger.warn('Failed to log failed chatbot query:', err.message));
    
    return res.status(500).json({ error: error.message || 'Internal server error.' });
  }
}

module.exports = {
  generateItinerary,
  streamItinerary,
  saveItinerary,
  askDoubt,
};
