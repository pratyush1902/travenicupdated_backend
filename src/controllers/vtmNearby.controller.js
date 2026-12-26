const prisma = require('../config/database');
const logger = require('../utils/logger');
const { executeNearbySearch } = require('../services/nearbySearch.service');
const { buildVtmContext } = require('./vtm.controller');
const { trackEvent } = require('../services/analytics.service');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');
const { getDestinationTimezone, getLocalClock } = require('../utils/destinationTimezone');

/**
 * POST /vtm/nearby/search
 * Paginated follow-up ("Show more") using the exact shared nearby search service.
 */
async function searchNearbyMore(req, res) {
  try {
    const userId = req.user.userId;
    const {
      category = 'spot',
      query = null,
      anchor = 'current_location',
      place_name = null,
      open_now = false,
      max_price = null,
      offset = 3,
      tripId = null,
      location = null,
      fallbackStopId = null,
      fallbackAreaName = null,
      clientPlatform = null,
    } = req.body || {};

    const ctx = await buildVtmContext(userId, tripId).catch(() => null);
    const result = await executeNearbySearch({
      category,
      query,
      anchor,
      place_name,
      open_now: Boolean(open_now),
      max_price: typeof max_price === 'number' ? max_price : null,
      offset: Number.parseInt(offset, 10) || 0,
      userId,
      ctx,
      incomingLocation: location,
      fallbackStopId,
      fallbackAreaName,
      clientPlatform: clientPlatform || req.headers?.['x-travenic-client'] || null,
      chatSource: 'nearby_show_more',
      skipQuotaCheck: Number.parseInt(offset, 10) > 0,
    });

    if (!result.ok) {
      return res.status(result.status || 400).json({ error: result.answer || 'Invalid search request.' });
    }
    return res.status(200).json(result);
  } catch (err) {
    logger.error('searchNearbyMore error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Failed to load more nearby places.' });
  }
}

/**
 * POST /vtm/nearby/add-to-plan
 * Explicitly confirms and adds a selected nearby card into today's ItineraryDay.
 * Never mutates an itinerary without confirmed === true.
 */
async function confirmAddNearbyToPlan(req, res) {
  try {
    const userId = req.user.userId;
    const {
      confirmed,
      tripId = null,
      place = {},
    } = req.body || {};

    if (confirmed !== true) {
      return res.status(400).json({
        error: 'Explicit user confirmation is required before adding a place to your plan.',
        code: 'CONFIRMATION_REQUIRED',
      });
    }

    if (!place || !place.name) {
      return res.status(400).json({ error: 'Place details with a valid name are required.' });
    }

    const ctx = await buildVtmContext(userId, tripId);
    if (!ctx?.trip) {
      return res.status(404).json({ error: 'Create or open an active trip before adding places to a daily plan.' });
    }

    // Ownership / editor authorization
    const isOwner = ctx.trip.userId === userId;
    let canEdit = isOwner;
    if (!canEdit) {
      const member = await prisma.tripMember.findFirst({
        where: { tripId: ctx.trip.id, userId },
        select: { role: true },
      });
      canEdit = member?.role === 'OWNER' || member?.role === 'EDITOR';
    }
    if (!canEdit) {
      return res.status(403).json({ error: 'Only the trip owner or editors can update this itinerary.' });
    }

    // Locate target ItineraryDay (prefer today's ItineraryDay or first ItineraryDay)
    let targetDay = ctx.day;
    if (!targetDay) {
      const destId = ctx.destinationId || ctx.trip.destinationId;
      if (!destId) {
        return res.status(400).json({ error: 'Trip has no destination configured for daily blocks.' });
      }
      targetDay = await prisma.itineraryDay.findFirst({
        where: { tripId: ctx.trip.id },
        orderBy: { dayNumber: 'asc' },
      });
      if (!targetDay) {
        targetDay = await prisma.itineraryDay.create({
          data: {
            tripId: ctx.trip.id,
            dayNumber: 1,
            date: ctx.trip.startDate || new Date(),
            destinationId: destId,
          },
        });
      }
    }

    const tz = getDestinationTimezone({ destinationName: ctx.destinationName });
    const clock = getLocalClock(tz);
    const slotType =
      clock.minutesFromMidnight < 12 * 60
        ? 'MORNING'
        : clock.minutesFromMidnight < 17 * 60
          ? 'AFTERNOON'
          : 'EVENING';

    const category = String(place.category || '').toLowerCase();
    const blockType = category === 'food' ? 'FOOD' : category === 'activity' ? 'ACTIVITY' : 'SPOT';

    const createdBlock = await prisma.$transaction(async (tx) => {
      let slot = await tx.slot.findFirst({
        where: { dayId: targetDay.id, slotType },
        include: { blocks: { orderBy: { orderIndex: 'asc' } } },
      });

      if (!slot) {
        const slotDefaults = {
          MORNING: { startTime: '08:00', endTime: '12:00', position: 0 },
          AFTERNOON: { startTime: '12:00', endTime: '17:00', position: 1 },
          EVENING: { startTime: '17:00', endTime: '21:00', position: 2 },
        }[slotType];
        slot = await tx.slot.create({
          data: {
            dayId: targetDay.id,
            slotType,
            ...slotDefaults,
          },
          include: { blocks: true },
        });
      }

      const maxOrder = slot.blocks.reduce((m, b) => Math.max(m, b.orderIndex || 0), 0);
      const validSpotId =
        place.spotId
          ? (await tx.travelSpot.findUnique({ where: { id: String(place.spotId) }, select: { id: true } }))?.id || null
          : null;

      return tx.block.create({
        data: {
          slotId: slot.id,
          blockType,
          spotId: validSpotId,
          title: String(place.name).slice(0, 140),
          description: place.reason || place.address || 'Added via VTM Live nearby suggestion',
          startTime: clock.hhmm,
          duration: category === 'food' ? 45 : 60,
          orderIndex: maxOrder + 1,
          metadata: {
            addedViaNearbySearch: true,
            source: place.source || 'nearby_search',
            sourceId: place.sourceId || null,
            price: place.price || null,
            openStatusText: place.openStatusText || null,
          },
        },
      });
    });

    await trackEvent({
      userId,
      tripId: ctx.trip.id,
      eventType: 'nearby_add_to_plan_confirmed',
      metadata: { category: category || 'spot', source: place.source || 'nearby' },
    });

    return res.status(200).json({
      added: true,
      dayId: targetDay.id,
      dayNumber: targetDay.dayNumber,
      slotType,
      block: createdBlock,
      message: `Added **${place.name}** to Day ${targetDay.dayNumber} (${slotType.toLowerCase()})!`,
    });
  } catch (err) {
    logger.error('confirmAddNearbyToPlan error:', sanitizeErrorMessage(err));
    return res.status(500).json({ error: 'Could not add that place to your plan.' });
  }
}

module.exports = {
  searchNearbyMore,
  confirmAddNearbyToPlan,
};
