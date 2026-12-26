const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const vtmService = require('./vtm.service');
const { getConsentStatus } = require('./location.service');
const { checkTripFeatureAccess } = require('./entitlement.service');
const { getDestinationTimezone, getLocalClock } = require('../utils/destinationTimezone');
const { evaluatePlaceOpeningStatus, hasOpeningHoursData } = require('../utils/openingHours');

function buildArrivalNotificationBody({ block, spot, openInfo }) {
  const parts = [];

  if (spot && hasOpeningHoursData(spot)) {
    if (openInfo?.closesAt) {
      parts.push(`Closes at ${openInfo.closesAt}.`);
    } else if (openInfo?.label) {
      parts.push(`${openInfo.label}.`);
    }
  } else {
    parts.push('Please confirm timings on site.');
  }

  if (block?.endTime) {
    parts.push(`Plan to leave by ${block.endTime}.`);
  }

  if (spot?.travelTips) {
    const cleanTip = String(spot.travelTips).trim().replace(/\s+/g, ' ');
    parts.push(cleanTip.length > 90 ? `${cleanTip.slice(0, 87)}...` : cleanTip);
  }

  return parts.join(' ');
}

/**
 * Handles a discrete geofence transition ('enter' | 'exit') for one of today's stops.
 * Respects paid tier split, revoked consent, destination timezone quiet hours (22:00-07:00),
 * and VTM anti-spam limits (max 3 live alerts inside 6 total daily notifications).
 */
async function triggerLiveAlertFromGeofence({
  userId,
  tripId,
  blockId = null,
  spotId = null,
  eventType = 'enter',
  now = new Date(),
  sendPushFn = null,
  recordOnlyOffline = false,
  deliveredLocallyAt = null,
}) {
  const effectiveNow =
    recordOnlyOffline && deliveredLocallyAt ? new Date(deliveredLocallyAt) : now;
  const safeNow = Number.isNaN(effectiveNow.getTime()) ? new Date() : effectiveNow;
  const normalizedEvent = String(eventType || '').toLowerCase();
  if (normalizedEvent !== 'enter' && normalizedEvent !== 'exit') {
    return { sent: false, status: 400, error: 'eventType must be enter or exit.' };
  }
  if (!tripId) {
    return { sent: false, status: 400, error: 'tripId is required.' };
  }

  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    select: {
      id: true,
      userId: true,
      status: true,
      isDemo: true,
      destination: {
        select: {
          name: true,
          state: { select: { name: true } },
        },
      },
    },
  });

  if (!trip || (trip.isDemo && !VTM_LIVE_CONFIG.isDemoModeEnabled())) {
    return { sent: false, status: 404, error: 'Trip not found.' };
  }

  // Group trips allow only the trip owner to trigger live alerts
  if (trip.userId !== userId) {
    return { sent: false, status: 403, error: 'Only the trip owner can trigger live trip alerts.' };
  }

  if (trip.status !== 'ONGOING') {
    return { sent: false, skipped: 'trip_not_ongoing' };
  }

  if (VTM_LIVE_CONFIG.tierSplit.backgroundAlerts === 'PAID') {
    const access = await checkTripFeatureAccess(userId, tripId, 'Background Live Alerts');
    if (!access.allowed) {
      return { sent: false, status: access.status, body: access.body, skipped: 'tier_required' };
    }
  }

  const consent = await getConsentStatus(userId);
  if (!consent || !consent.granted) {
    return { sent: false, skipped: 'consent_revoked' };
  }

  const timeZone = getDestinationTimezone({
    destinationName: trip.destination?.name,
    stateName: trip.destination?.state?.name,
  });
  const localClock = getLocalClock(timeZone, safeNow);
  const isoDate = localClock.isoDate;

  const day = await prisma.itineraryDay.findFirst({
    where: {
      tripId,
      date: {
        gte: new Date(`${isoDate}T00:00:00Z`),
        lte: new Date(`${isoDate}T23:59:59Z`),
      },
    },
    include: {
      newSlots: {
        orderBy: { position: 'asc' },
        include: {
          blocks: {
            orderBy: { orderIndex: 'asc' },
            include: { spot: true },
          },
        },
      },
    },
  });

  const blocks = day?.newSlots?.flatMap((s) => s.blocks || []) || [];
  const targetIdx = blocks.findIndex((b) =>
    (blockId && b.id === blockId) || (spotId && b.spotId === spotId)
  );
  const targetBlock = targetIdx >= 0 ? blocks[targetIdx] : null;
  const spot = targetBlock?.spot || (spotId
    ? await prisma.travelSpot.findUnique({ where: { id: spotId } })
    : null);

  if (normalizedEvent === 'exit') {
    // Exits primarily cancel local "time to leave" reminders on the phone; no intrusive push unless next stop exists.
    const nextBlock = targetIdx >= 0
      ? blocks.slice(targetIdx + 1).find((b) => b.blockType === 'SPOT' || b.blockType === 'ACTIVITY')
      : null;

    return {
      sent: false,
      handled: true,
      eventType: 'exit',
      cancelLeaveReminderBlockId: targetBlock?.id || blockId || null,
      nextStop: nextBlock
        ? {
            blockId: nextBlock.id,
            title: nextBlock.title || nextBlock.spot?.name || 'Next stop',
            startTime: nextBlock.startTime || null,
          }
        : null,
      timeZone,
    };
  }

  const stopTitle = targetBlock?.title || spot?.name || 'your scheduled stop';
  const openInfo = spot
    ? evaluatePlaceOpeningStatus({
        openingHours: spot.openingHours,
        openingTime: spot.openingTime,
        closingTime: spot.closingTime,
        closedDays: spot.closedDays,
        open24Hours: spot.open24Hours,
        timeZone,
        now: safeNow,
      })
    : { status: 'UNKNOWN', label: 'Please confirm timings' };

  const title = `Arrived at ${stopTitle}`;
  const body = buildArrivalNotificationBody({ block: targetBlock, spot, openInfo });
  const dedupeId = targetBlock?.id || spot?.id || 'stop';

  const notification = await vtmService.deliver({
    userId,
    tripId,
    type: 'BLOCK_REMINDER',
    title,
    body,
    data: {
      state: 'AT_STOP',
      eventType: 'enter',
      blockId: targetBlock?.id || blockId || null,
      spotId: spot?.id || spotId || null,
      stopTitle,
      reconciledOffline: Boolean(recordOnlyOffline),
    },
    dedupeKey: `live:geo:enter:${tripId}:${isoDate}:${dedupeId}`,
    timeZone,
    now: safeNow,
    sendPush: !recordOnlyOffline,
    sendPushFn,
  });

  if (!notification) {
    return {
      sent: false,
      reconciledOffline: Boolean(recordOnlyOffline),
      skipped: vtmService.isQuietHours(safeNow, timeZone) ? 'quiet_hours' : 'cap_or_dedupe',
      timeZone,
    };
  }

  return {
    sent: !recordOnlyOffline,
    reconciledOffline: Boolean(recordOnlyOffline),
    recorded: true,
    notification,
    timeZone,
  };
}

module.exports = {
  triggerLiveAlertFromGeofence,
  buildArrivalNotificationBody,
};
