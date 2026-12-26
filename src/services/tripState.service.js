const prisma = require('../config/database');
const logger = require('../utils/logger');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const { getDestinationTimezone, getLocalClock } = require('../utils/destinationTimezone');
const { evaluatePlaceOpeningStatus, hasOpeningHoursData, OSM_DAYS } = require('../utils/openingHours');
const { isSpotClosedOn, enforceSlotAffinity, optimizeSlotOrder, haversineKm } = require('./itineraryPostProcess');
const { getNearbyTravelTimesTable, getLiveRoadRoute, distanceToPolylineKm } = require('./routing.service');
const { executeNearbySearch } = require('./nearbySearch.service');
const { trackEvent } = require('./analytics.service');

const KM_THRESHOLD_M = 1000;

function parseHM(hm) {
  if (!hm || typeof hm !== 'string') return null;
  const m = hm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function formatHM(totalMinutes) {
  const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, '0')}:${String(normalized % 60).padStart(2, '0')}`;
}

function isValidCoord(lat, lng) {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(lat === 0 && lng === 0) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function shiftIsoDate(isoDate, deltaDays) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function resolveSpotTimingInfo(spot, timeZone, now) {
  if (!spot || !hasOpeningHoursData(spot)) {
    return {
      hasHours: false,
      status: 'UNKNOWN',
      label: 'Please confirm timings',
      closesAt: null,
      closesMinutes: null,
    };
  }
  const ev = evaluatePlaceOpeningStatus({
    openingHours: spot.openingHours || null,
    open24Hours: Boolean(spot.open24Hours),
    openingTime: spot.openingTime || null,
    closingTime: spot.closingTime || null,
    closedDays: spot.closedDays || null,
    timeZone,
    now,
  });
  let closesMinutes = ev.closesAt ? parseHM(ev.closesAt) : parseHM(spot.closingTime);
  const opensMinutes = parseHM(spot.openingTime);
  // If closing hour is earlier than opening hour (e.g. 18:00-02:00), closing occurs past midnight (+1440)
  if (closesMinutes !== null && opensMinutes !== null && closesMinutes < opensMinutes) {
    closesMinutes += 1440;
  } else if (closesMinutes !== null && closesMinutes < 300) {
    closesMinutes += 1440;
  }
  return {
    hasHours: true,
    status: ev.status,
    label: ev.open24Hours || ev.label === 'Open 24 hours'
      ? 'Open 24 hours'
      : ev.closesAt
      ? `Closes at ${ev.closesAt}`
      : 'Please confirm timings',
    closesAt: ev.closesAt || spot.closingTime || null,
    closesMinutes,
  };
}

function openStatusRank(status) {
  if (status === 'OPEN') return 2;
  if (status === 'UNKNOWN') return 1;
  return 0;
}

function sortSuggestionsOpenFirst(cards = []) {
  return [...cards].sort((a, b) => openStatusRank(b.openStatus) - openStatusRank(a.openStatus));
}

function formatOpenAwareSuggestionCopy(suggestions = [], prefixText) {
  if (!suggestions.length) return prefixText;
  const openCount = suggestions.filter((s) => s.openStatus === 'OPEN').length;
  const unknownCount = suggestions.filter((s) => s.openStatus !== 'OPEN').length;
  if (unknownCount === 0) {
    return `${prefixText} Here are verified places open now nearby from our database.`;
  }
  if (openCount > 0) {
    return `${prefixText} Places confirmed open now are ranked first; please call to confirm timings where hours are unconfirmed.`;
  }
  return `${prefixText} Here are verified places from our database, though their hours are unconfirmed — please call to confirm before visiting.`;
}

function parseBlockVisitFlags(b, visitedIds) {
  const metaStatus = b.metadata?.visitStatus || (b.metadata?.visited ? 'visited' : null);
  const visited = (b.spotId ? visitedIds.has(b.spotId) : false) || metaStatus === 'visited';
  const skipped = !visited && metaStatus === 'skipped';
  const stillGoing = !visited && !skipped && metaStatus === 'still_going';
  const visitStatus = visited ? 'visited' : skipped ? 'skipped' : stillGoing ? 'still_going' : 'unknown';
  return { visited, skipped, stillGoing, visitStatus };
}

function buildVisitCheckInPrompt(blk) {
  if (!blk) return null;
  const scheduledWindow = blk.startTime ? `${blk.startTime}${blk.endTime ? `–${blk.endTime}` : ''}` : null;
  return {
    promptType: 'VISIT_CHECKIN',
    blockId: blk.id,
    spotId: blk.spotId || null,
    stopTitle: blk.title,
    scheduledWindow,
    question: `Did you visit ${blk.title}?`,
    options: ['Yes', 'Skipped', 'Still going'],
  };
}

function detectInterCityTransferDay(trip, orderedDays, activeDay, rawBlocks, timeZone) {
  const hasInterCityBlock = (rawBlocks || []).some((b) => {
    if (b.blockType !== 'TRAVEL') return false;
    if (b.travelType === 'inter_destination') return true;
    const fromDest = b.fromSpot?.destinationId || b.metadata?.fromDestinationId || null;
    const toDest = b.toSpot?.destinationId || b.metadata?.toDestinationId || null;
    if (fromDest && toDest && fromDest !== toDest) return true;
    const text = `${b.title || ''} ${b.description || ''}`;
    return /\b(inter-?city|flight|train|railway|airport|highway transfer|transfer to|city transfer)\b/i.test(text);
  });
  if (hasInterCityBlock) return true;

  if (activeDay?.destinationId && Array.isArray(orderedDays) && orderedDays.length > 1) {
    const idx = orderedDays.findIndex((d) => d.id === activeDay.id);
    if (idx > 0 && orderedDays[idx - 1]?.destinationId && orderedDays[idx - 1].destinationId !== activeDay.destinationId) {
      return true;
    }
  }

  const activeDayIso = activeDay?.date instanceof Date
    ? activeDay.date.toISOString().slice(0, 10)
    : String(activeDay?.date || '').slice(0, 10);
  const transitTypes = new Set(['FLIGHT', 'TRAIN', 'BUS', 'FERRY']);
  for (const eb of trip?.externalBookings || []) {
    if (eb.status !== 'CONFIRMED' || !transitTypes.has(eb.type)) continue;
    const sameDayNumber = eb.dayNumber != null && activeDay?.dayNumber != null && eb.dayNumber === activeDay.dayNumber;
    const depIso = eb.departureTime ? getLocalClock(timeZone, new Date(eb.departureTime)).isoDate : null;
    const sameDate = Boolean(depIso && activeDayIso && depIso === activeDayIso);
    if (sameDayNumber || sameDate) return true;
  }

  return false;
}

function isHotelTravelText(text) {
  return /\b(hotel|hostel|stay|resort|homestay|lodge|guesthouse|check[- ]?in|check[- ]?out|accommodation)\b/i.test(String(text || ''));
}

async function detectHotelToStopTravel({
  trip,
  travelBlocks,
  enrichedBlocks,
  location,
  hotelCoords,
  relNowMinutes,
  roadRouteFn,
}) {
  for (const tb of travelBlocks || []) {
    const mentionsHotel = isHotelTravelText(`${tb.title || ''} ${tb.description || ''}`)
      || tb.metadata?.legType === 'hotel_to_stop'
      || Boolean(tb.metadata?.fromHotel || tb.metadata?.toHotel);
    if (!mentionsHotel) continue;
    if (tb.startMinutes == null && tb.endMinutes == null) {
      if (!enrichedBlocks.some((b) => b.visited)) return { isHotelTravel: true, osrmFailed: false };
    } else {
      const winStart = (tb.startMinutes ?? tb.endMinutes) - 20;
      const winEnd = (tb.endMinutes ?? tb.startMinutes) + 20;
      if (relNowMinutes >= winStart && relNowMinutes <= winEnd) {
        return { isHotelTravel: true, osrmFailed: false };
      }
    }
  }

  if (hotelCoords && isValidCoord(hotelCoords.lat, hotelCoords.lng) && location && isValidCoord(location.lat, location.lng)) {
    const distToHotel = haversineKm(location.lat, location.lng, hotelCoords.lat, hotelCoords.lng);
    if (distToHotel <= VTM_LIVE_CONFIG.offRouteKm) {
      return { isHotelTravel: true, osrmFailed: false };
    }
    const targetStops = enrichedBlocks.filter((b) => !b.skipped && b.hasCoordinates);
    if (targetStops.length > 0) {
      const candidateStop = targetStops.find((b) => !b.visited) || targetStops[targetStops.length - 1];
      const road = await roadRouteFn([
        { lat: hotelCoords.lat, lng: hotelCoords.lng },
        { lat: candidateStop.lat, lng: candidateStop.lng },
      ]);
      if (road?.ok && road?.osrmUsed && Array.isArray(road.coordinates) && road.coordinates.length >= 2) {
        const corridorDist = distanceToPolylineKm(location, road.coordinates);
        if (typeof corridorDist === 'number' && corridorDist <= VTM_LIVE_CONFIG.offRouteKm) {
          return { isHotelTravel: true, osrmFailed: false };
        }
      } else if (!road?.osrmUsed) {
        return { isHotelTravel: false, osrmFailed: true };
      }
    }
  }

  const hasConfirmedHotel = (trip?.externalBookings || []).some(
    (eb) => eb.status === 'CONFIRMED' && (eb.type === 'HOTEL' || eb.type === 'HOSTEL')
  );
  if (hasConfirmedHotel && enrichedBlocks.length > 0) {
    const noneVisitedYet = !enrichedBlocks.some((b) => b.visited);
    const firstStart = enrichedBlocks[0]?.startMinutes;
    if (noneVisitedYet && firstStart !== null && relNowMinutes <= firstStart + 15) {
      return { isHotelTravel: true, osrmFailed: false };
    }
  }

  return { isHotelTravel: false, osrmFailed: false };
}

function isQuietHoursInZone(timeZone, now = new Date()) {
  const clock = getLocalClock(timeZone, now);
  const startMin = parseHM(VTM_LIVE_CONFIG.quietHours?.start || '22:00') ?? 22 * 60;
  const endMin = parseHM(VTM_LIVE_CONFIG.quietHours?.end || '07:00') ?? 7 * 60;
  return clock.minutesFromMidnight >= startMin || clock.minutesFromMidnight < endMin;
}

/**
 * Determine active ItineraryDay (supporting overnight/past-midnight trips) & normalized block timeline.
 */
function selectActiveDayAndBlocks(trip, localClock, visitedIds = new Set()) {
  const days = Array.isArray(trip?.itineraryDays) ? [...trip.itineraryDays].sort((a, b) => a.dayNumber - b.dayNumber) : [];
  const todayIso = localClock.isoDate;
  const prevIso = shiftIsoDate(todayIso, -1);

  const dayIso = (d) => (d?.date instanceof Date ? d.date.toISOString().slice(0, 10) : String(d?.date || '').slice(0, 10));

  let activeDay = days.find((d) => dayIso(d) === todayIso) || null;
  let overnightFromYesterday = false;

  // Check if we're in early morning (<05:00) continuation of yesterday's late-night schedule (crossing midnight)
  if (localClock.minutesFromMidnight < 300) {
    const yesterdayDay = days.find((d) => dayIso(d) === prevIso);
    if (yesterdayDay) {
      const yBlocks = [];
      for (const slot of yesterdayDay.newSlots || []) {
        for (const b of slot.blocks || []) yBlocks.push(b);
      }
      const hasOvernightStop = yBlocks.some((b) => {
        if (b.blockType === 'TRAVEL' || b.blockType === 'FREE_TIME') return false;
        if (b.spotId && visitedIds.has(b.spotId)) return false;
        const sMin = parseHM(b.startTime);
        const eMin = parseHM(b.endTime);
        const spOpen = parseHM(b.spot?.openingTime);
        const spClose = parseHM(b.spot?.closingTime);
        const blockCrosses = sMin !== null && eMin !== null && eMin < sMin;
        const spotCrosses = spOpen !== null && spClose !== null && spClose < spOpen;
        const postMidnightEnd = eMin !== null && eMin < 300;
        const lateEveningBlock = sMin !== null && sMin >= 21 * 60;
        return blockCrosses || spotCrosses || postMidnightEnd || lateEveningBlock;
      });
      if (hasOvernightStop && (!activeDay || localClock.minutesFromMidnight < 240)) {
        activeDay = yesterdayDay;
        overnightFromYesterday = true;
      }
    }
  }

  // Fallback to dayNumber matching today's trip offset if dates are close
  if (!activeDay && days.length > 0 && trip.startDate && trip.endDate) {
    const startIso = dayIso({ date: trip.startDate });
    const endIso = dayIso({ date: trip.endDate });
    if (todayIso >= startIso && todayIso <= endIso) {
      activeDay = days[0];
    }
  }

  if (!activeDay) {
    // Check if legacy TripDay exists for today
    const legacyDays = Array.isArray(trip?.tripDays) ? trip.tripDays : [];
    const legacyToday = legacyDays.find((d) => dayIso(d) === todayIso) || null;
    if (legacyToday && Array.isArray(legacyToday.itineraryItems) && legacyToday.itineraryItems.length > 0) {
      return { activeDay: null, legacyTripDay: legacyToday, isLegacy: true, blocks: [], relNowMinutes: localClock.minutesFromMidnight };
    }
    return { activeDay: null, legacyTripDay: null, isLegacy: false, blocks: [], relNowMinutes: localClock.minutesFromMidnight };
  }

  const modernSlots = [...(activeDay.newSlots || [])].sort((a, b) => (a.position || 0) - (b.position || 0));
  const rawBlocks = [];
  for (const slot of modernSlots) {
    const ordered = [...(slot.blocks || [])].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
    for (const b of ordered) {
      rawBlocks.push({ ...b, slotType: slot.slotType, slotId: slot.id });
    }
  }

  // Detect legacy ItinerarySlots (when newSlots has no blocks)
  if (rawBlocks.length === 0) {
    const hasOldItinerarySlots = Array.isArray(activeDay.slots) && activeDay.slots.some((s) => (s.spots || []).length > 0);
    const matchingLegacyTripDay = (trip.tripDays || []).find((td) => td.dayNumber === activeDay.dayNumber || dayIso(td) === dayIso(activeDay));
    const hasOldTripDayItems = matchingLegacyTripDay && (matchingLegacyTripDay.itineraryItems || []).length > 0;
    if (hasOldItinerarySlots || hasOldTripDayItems) {
      return {
        activeDay,
        legacyTripDay: matchingLegacyTripDay || null,
        isLegacy: true,
        blocks: [],
        relNowMinutes: localClock.minutesFromMidnight,
      };
    }
  }

  const relNowMinutes = overnightFromYesterday
    ? localClock.minutesFromMidnight + 1440
    : localClock.minutesFromMidnight;

  const normalizeWindow = (() => {
    let sawEvening = false;
    return (b) => {
      let sMin = parseHM(b.startTime);
      let eMin = parseHM(b.endTime);
      if (sMin !== null && sMin >= 18 * 60) sawEvening = true;
      if (sMin !== null && sawEvening && sMin < 300) sMin += 1440;
      if (eMin !== null && ((sMin !== null && eMin < sMin) || (sawEvening && eMin < 300))) eMin += 1440;
      return { sMin, eMin };
    };
  })();

  const normalizedRaw = rawBlocks.map((b) => {
    const { sMin, eMin } = normalizeWindow(b);
    return { ...b, startMinutes: sMin, endMinutes: eMin };
  });

  const travelBlocks = normalizedRaw.filter((b) => b.blockType === 'TRAVEL');
  const isInterCityTransferDay = detectInterCityTransferDay(trip, days, activeDay, rawBlocks, localClock.timeZone || 'Asia/Kolkata');

  const blocks = normalizedRaw
    .filter((b) => b.blockType !== 'TRAVEL' && b.blockType !== 'FREE_TIME')
    .map((b) => {
      const visitFlags = parseBlockVisitFlags(b, visitedIds);
      return {
        id: b.id,
        slotId: b.slotId,
        slotType: b.slotType,
        blockType: b.blockType,
        spotId: b.spotId || null,
        title: b.title,
        description: b.description || null,
        startTime: b.startTime || null,
        endTime: b.endTime || null,
        startMinutes: b.startMinutes,
        endMinutes: b.endMinutes,
        duration: b.duration || b.spot?.visitDurationMinutes || 60,
        orderIndex: b.orderIndex || 0,
        metadata: b.metadata || {},
        visited: visitFlags.visited,
        skipped: visitFlags.skipped,
        stillGoing: visitFlags.stillGoing,
        visitStatus: visitFlags.visitStatus,
        spot: b.spot || null,
        hasCoordinates: Boolean(b.spot && isValidCoord(b.spot.latitude, b.spot.longitude)),
        lat: b.spot && isValidCoord(b.spot.latitude, b.spot.longitude) ? b.spot.latitude : null,
        lng: b.spot && isValidCoord(b.spot.latitude, b.spot.longitude) ? b.spot.longitude : null,
      };
    });

  return {
    activeDay,
    legacyTripDay: null,
    isLegacy: false,
    blocks,
    travelBlocks,
    isInterCityTransferDay,
    relNowMinutes,
    overnightFromYesterday,
  };
}

function collectProtectedBookings(trip, dayNumber, blocks) {
  const paidInternal = (trip?.bookings || []).filter((b) => ['PAID', 'ACCEPTED'].includes(b.status));
  const confirmedExternal = (trip?.externalBookings || []).filter((b) => b.status === 'CONFIRMED');
  const protectedBlockIds = new Set();
  const bookingItems = [];

  for (const b of paidInternal) {
    const label = b.activity?.name || `Paid Booking (${b.type})`;
    bookingItems.push({ id: b.id, source: 'travenic_booking', title: label, scheduledDate: b.scheduledDate });
  }
  for (const eb of confirmedExternal) {
    if (eb.dayNumber != null && dayNumber != null && eb.dayNumber !== dayNumber) continue;
    bookingItems.push({
      id: eb.id,
      source: 'external_booking',
      title: eb.title,
      type: eb.type,
      departureTime: eb.departureTime || eb.checkIn || null,
    });
  }

  for (const blk of blocks) {
    const blkTitleNorm = String(blk.title || '').toLowerCase();
    const metaBookingTitle = String(blk.metadata?.paidBookingTitle || '').toLowerCase();
    const isMatched =
      Boolean(metaBookingTitle) ||
      bookingItems.some((bi) => {
        const t = String(bi.title || '').toLowerCase();
        return t && (blkTitleNorm.includes(t) || t.includes(blkTitleNorm));
      });
    if (isMatched) protectedBlockIds.add(blk.id);
  }

  return { protectedBlockIds, bookingItems };
}

function serializeBlocksPreview(blocks) {
  return blocks.map((b) => ({
    id: b.id,
    slotType: b.slotType,
    spotId: b.spotId,
    title: b.title,
    startTime: b.startTime,
    endTime: b.endTime,
    duration: b.duration,
    protectedBooking: Boolean(b.protectedBooking),
  }));
}

/**
 * Validate every newly proposed day plan through Travenic's existing deterministic itinerary rules:
 * - Closed-weekday filtering (`isSpotClosedOn`)
 * - Opening hours & midnight-crossing checks (`evaluatePlaceOpeningStatus`)
 * - Sunrise / sunset slot enforcement (`enforceSlotAffinity`)
 * - Route order optimization (`optimizeSlotOrder`)
 * - Protected paid bookings are never dropped or moved automatically
 */
function validateCandidatePlanAgainstItineraryChecks(candidateBlocks, dayDate, timeZone, now) {
  const slotsObj = { morning: [], afternoon: [], evening: [] };
  for (const b of candidateBlocks) {
    const slotKey = String(b.slotType || 'AFTERNOON').toLowerCase();
    const targetKey = slotsObj[slotKey] ? slotKey : 'afternoon';
    slotsObj[targetKey].push({
      ...b,
      spot: b.title,
      name: b.title,
      latitude: b.lat,
      longitude: b.lng,
      recommendedVisitSlot: b.spot?.recommendedVisitSlot || 'anytime',
      tags: b.spot?.tags || [],
      closedDays: b.spot?.closedDays || [],
    });
  }

  // Filter closed-day / currently-closed unprotected spots cleanly (never auto-drop protected bookings)
  for (const slotKey of Object.keys(slotsObj)) {
    slotsObj[slotKey] = slotsObj[slotKey].filter((item) => {
      if (item.protectedBooking) return true;
      if (item.spotObj && isSpotClosedOn(item.spotObj, dayDate)) return false;
      if (item.spotObj && hasOpeningHoursData(item.spotObj)) {
        const evalRes = resolveSpotTimingInfo(item.spotObj, timeZone, now);
        if (evalRes.status === 'CLOSED' && item.startTime && evalRes.closesMinutes !== null) {
          const sMin = parseHM(item.startTime);
          if (sMin !== null && sMin >= evalRes.closesMinutes) return false;
        }
      }
      return true;
    });
  }

  const pseudoDays = [{ day: 1, slots: slotsObj }];
  enforceSlotAffinity(pseudoDays);
  optimizeSlotOrder(pseudoDays);

  const reordered = [];
  for (const [slotKey, list] of Object.entries(pseudoDays[0].slots)) {
    for (const item of list) {
      reordered.push({
        id: item.id,
        slotId: item.slotId,
        slotType: slotKey.toUpperCase(),
        spotId: item.spotId,
        title: item.title,
        startTime: item.startTime,
        endTime: item.endTime,
        duration: item.duration,
        lat: item.lat,
        lng: item.lng,
        protectedBooking: Boolean(item.protectedBooking),
      });
    }
  }
  return reordered;
}

function findAtRiskBookings(bookingItems, blocks, protectedBlockIds, delayMinutes, timeZone) {
  const risks = [];
  for (const blk of blocks) {
    if (!protectedBlockIds.has(blk.id) || blk.visited) continue;
    if (blk.startMinutes !== null && delayMinutes > 0) {
      risks.push({
        title: blk.metadata?.paidBookingTitle || blk.title,
        scheduledTime: blk.startTime,
        reason: `Running ~${delayMinutes} min behind risks missing paid booking "${blk.metadata?.paidBookingTitle || blk.title}" at ${blk.startTime}. We will not move or cancel it automatically.`,
      });
    }
  }
  if (risks.length === 0 && delayMinutes >= VTM_LIVE_CONFIG.runningLateMinutes) {
    for (const bi of bookingItems) {
      if (bi.departureTime) {
        const dtClock = getLocalClock(timeZone, new Date(bi.departureTime));
        risks.push({
          title: bi.title,
          scheduledTime: dtClock.hhmm,
          reason: `Confirmed booking "${bi.title}" at ${dtClock.hhmm} is protected and will not be changed automatically.`,
        });
      }
    }
  }
  return risks;
}

/**
 * Pure/composable core state evaluator (original Phase 3 spec):
 * Priority order:
 * 1. NO_ACTIVE_TRIP
 * 2. AT_STOP (<= 200m)
 * 3. OFF_ROUTE (> 5 km from all stops AND OSRM road route)
 * 4. RUNNING_LATE (>= 20m behind OR predicted arrival after closing time)
 * 5. FREE_TIME (>= 45m before next stop)
 * 6. ON_TRACK (no notification)
 */
async function evaluate_trip_state(trip, location, now = new Date(), deps = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const routingTableFn = deps.routingTableFn || getNearbyTravelTimesTable;
  const roadRouteFn = deps.roadRouteFn || getLiveRoadRoute;
  const candidateSpotsOverride = deps.candidateSpotsOverride || null;
  const searchNearbyFn = deps.nearbySearchFn || executeNearbySearch;
  const hasValidLoc = Boolean(location && isValidCoord(location.lat, location.lng));

  // Derive timezone from trip or location
  const defaultTimeZone = getDestinationTimezone({
    destinationName: trip?.destination?.name,
    stateName: trip?.destination?.state?.name,
    country: trip?.destination?.state?.country,
    lat: location?.lat,
    lng: location?.lng,
  });

  // ── 1. NO_ACTIVE_TRIP ────────────────────────────────────────────────────
  if (!trip || ['COMPLETED', 'CANCELLED'].includes(trip.status)) {
    let suggestions = [];
    if (hasValidLoc || trip?.destination?.name) {
      try {
        const nb = await searchNearbyFn({
          category: 'spot',
          anchor: hasValidLoc ? 'current_location' : 'named_place',
          place_name: hasValidLoc ? undefined : trip?.destination?.name,
          open_now: true,
          userId: deps.userId || trip?.userId || null,
          now: nowDate,
          incomingLocation: hasValidLoc ? { ...location, timestamp: nowDate.toISOString() } : undefined,
          routingTableFn,
          skipQuotaCheck: true,
        });
        suggestions = sortSuggestionsOpenFirst(
          (nb?.cards || []).slice(0, VTM_LIVE_CONFIG.resultsPerAnswer || 3)
        );
      } catch {
        suggestions = [];
      }
    }

    return {
      state: 'NO_ACTIVE_TRIP',
      priority: 1,
      timeZone: defaultTimeZone,
      sendNotification: suggestions.length > 0 && !isQuietHoursInZone(defaultTimeZone, nowDate),
      headline: 'No active trip right now',
      message: suggestions.length > 0
        ? formatOpenAwareSuggestionCopy(suggestions, 'You have no active trip today.')
        : 'You have no active trip today. Start a new trip plan whenever you are ready to explore.',
      suggestions,
      noNearbySuggestions: suggestions.length === 0,
      actions: [],
      atRiskBookings: [],
    };
  }

  const localClock = getLocalClock(defaultTimeZone, nowDate);
  const visitedIds = new Set(
    deps.visitedSpotIds ||
      (Array.isArray(trip.spotVisits) ? trip.spotVisits.map((v) => v.spotId) : [])
  );

  const selected = selectActiveDayAndBlocks(trip, { ...localClock, timeZone: defaultTimeZone }, visitedIds);

  // Legacy itinerary fallback (TripDay -> ItineraryItem without modern Slot/Block structure)
  if (selected.isLegacy) {
    return {
      state: 'ON_TRACK',
      priority: 6,
      timeZone: defaultTimeZone,
      localTime: localClock.hhmm,
      legacyItinerary: true,
      sendNotification: false,
      headline: 'Classic itinerary active',
      message: 'This trip uses an older itinerary format. Live turn-by-turn delay alerts require our modern Day Builder blocks, while chat and nearby search work normally.',
      suggestions: [],
      actions: [],
      atRiskBookings: [],
    };
  }

  if (!selected.activeDay) {
    return evaluate_trip_state(null, location, nowDate, deps);
  }

  const { activeDay, blocks, travelBlocks = [], isInterCityTransferDay = false, relNowMinutes } = selected;
  const dayDate = activeDay.date instanceof Date ? activeDay.date : nowDate;
  const { protectedBlockIds, bookingItems } = collectProtectedBookings(trip, activeDay.dayNumber, blocks);
  const enrichedBlocks = blocks.map((b) => ({
    ...b,
    protectedBooking: protectedBlockIds.has(b.id),
  }));

  const unvisitedBlocks = enrichedBlocks.filter((b) => !b.visited && !b.skipped);
  const pastUnknownStops = unvisitedBlocks.filter(
    (b) => b.endMinutes !== null && relNowMinutes > b.endMinutes && !b.stillGoing
  );
  // Real-user rule: If an earlier stop's visit is unknown (past endMinutes without "Still going"), do NOT mark user late for it.
  const eligibleStopsForTiming = unvisitedBlocks.filter(
    (b) => !(b.endMinutes !== null && relNowMinutes > b.endMinutes && !b.stillGoing)
  );
  const visitCheckInPrompt = pastUnknownStops.length > 0
    ? buildVisitCheckInPrompt(pastUnknownStops[0])
    : null;
  const locatedUnvisited = unvisitedBlocks.filter((b) => b.hasCoordinates);
  const quietHours = isQuietHoursInZone(defaultTimeZone, nowDate);

  // Build candidate alternative spots for swap/replan proposals (DB-only)
  let dbAlternatives = candidateSpotsOverride || [];
  if (!dbAlternatives.length && trip.destinationId) {
    const usedIds = new Set(enrichedBlocks.map((b) => b.spotId).filter(Boolean));
    try {
      dbAlternatives = await prisma.travelSpot.findMany({
        where: {
          destinationId: trip.destinationId,
          ...VTM_LIVE_CONFIG.getDemoFilter(),
          id: { notIn: [...usedIds] },
        },
        select: {
          id: true, name: true, type: true, latitude: true, longitude: true,
          openingTime: true, closingTime: true, openingHours: true, open24Hours: true,
          closedDays: true, visitDurationMinutes: true, recommendedVisitSlot: true, tags: true,
        },
        take: 8,
        orderBy: { priorityScore: 'desc' },
      });
    } catch {
      dbAlternatives = [];
    }
  }

  // ── 2. AT_STOP (<= 200 m from an unvisited located stop) ─────────────────
  if (hasValidLoc && locatedUnvisited.length > 0) {
    let closestBlock = null;
    let closestMeters = Infinity;
    for (const blk of locatedUnvisited) {
      const m = haversineKm(location.lat, location.lng, blk.lat, blk.lng) * KM_THRESHOLD_M;
      if (m < closestMeters) {
        closestMeters = m;
        closestBlock = blk;
      }
    }

    if (closestBlock && closestMeters <= VTM_LIVE_CONFIG.arrivalRadiusMeters) {
      const timing = resolveSpotTimingInfo(closestBlock.spot, defaultTimeZone, nowDate);
      let leaveMinutes = closestBlock.endMinutes || relNowMinutes + (closestBlock.duration || 60);
      if (timing.hasHours && timing.closesMinutes !== null && leaveMinutes > timing.closesMinutes) {
        leaveMinutes = Math.max(relNowMinutes + 15, timing.closesMinutes - 15);
      }
      const whenToLeave = formatHM(leaveMinutes);

      // Check whether staying until whenToLeave causes missing a later stop!
      const idx = unvisitedBlocks.findIndex((b) => b.id === closestBlock.id);
      const laterStops = unvisitedBlocks.slice(idx + 1);
      let missesLaterStop = null;
      let proposalData = null;

      if (laterStops.length > 0) {
        const nextStop = laterStops[0];
        let travelMins = nextStop.travelTimeMinutes || 20;
        if (nextStop.hasCoordinates && closestBlock.hasCoordinates) {
          const tbl = await routingTableFn(
            { lat: closestBlock.lat, lng: closestBlock.lng },
            [{ key: nextStop.id, lat: nextStop.lat, lng: nextStop.lng }]
          );
          const hit = tbl?.results?.get(nextStop.id);
          if (hit && hit.osrmUsed !== false && typeof hit.travelTimeMinutes === 'number') {
            travelMins = hit.travelTimeMinutes;
          }
        }
        const predictedArrivalAtNext = leaveMinutes + travelMins;
        const nextTiming = resolveSpotTimingInfo(nextStop.spot, defaultTimeZone, nowDate);
        const missesClosing = nextTiming.hasHours && nextTiming.closesMinutes !== null && predictedArrivalAtNext > nextTiming.closesMinutes;
        const missesStart = nextStop.startMinutes !== null && predictedArrivalAtNext - nextStop.startMinutes >= VTM_LIVE_CONFIG.runningLateMinutes;

        if (missesClosing || missesStart) {
          missesLaterStop = {
            stopTitle: nextStop.title,
            predictedArrival: formatHM(predictedArrivalAtNext),
            reason: missesClosing
              ? `Staying until ${whenToLeave} means reaching ${nextStop.title} around ${formatHM(predictedArrivalAtNext)}, after closing (${nextTiming.closesAt}).`
              : `Staying until ${whenToLeave} puts you ~${predictedArrivalAtNext - nextStop.startMinutes} min late for ${nextStop.title}.`,
          };
          const earlierLeaveMin = Math.max(relNowMinutes + 15, leaveMinutes - 30);
          const afterBlocks = enrichedBlocks.map((b) =>
            b.id === closestBlock.id && b.startMinutes !== null
              ? { ...b, endTime: formatHM(earlierLeaveMin), endMinutes: earlierLeaveMin, duration: Math.max(15, earlierLeaveMin - b.startMinutes) }
              : b
          );
          proposalData = {
            actionType: 'shorten_current_stop',
            label: `Leave ${closestBlock.title} by ${formatHM(earlierLeaveMin)}`,
            before: serializeBlocksPreview(enrichedBlocks),
            after: serializeBlocksPreview(validateCandidatePlanAgainstItineraryChecks(afterBlocks, dayDate, defaultTimeZone, nowDate)),
          };
        }
      }

      const risks = findAtRiskBookings(bookingItems, laterStops, protectedBlockIds, missesLaterStop ? 25 : 0, defaultTimeZone);
      const timingLine = timing.hasHours ? timing.label : 'Please confirm timings';
      const tips = closestBlock.spot?.travelTips || closestBlock.description || null;
      let msg = `You're at **${closestBlock.title}**. Timings: ${timingLine}. Plan to leave around **${whenToLeave}**.`;
      if (tips) msg += `\nTip: ${tips}`;
      if (missesLaterStop) msg += `\nWarning: ${missesLaterStop.reason}`;

      return {
        state: 'AT_STOP',
        priority: 2,
        timeZone: defaultTimeZone,
        localTime: localClock.hhmm,
        sendNotification: !quietHours,
        headline: `Arrived at ${closestBlock.title}`,
        message: msg,
        currentStop: {
          blockId: closestBlock.id,
          spotId: closestBlock.spotId,
          title: closestBlock.title,
          tips,
          scamWarning: closestBlock.spot?.scamWarning || null,
          timingsText: timingLine,
          hasHours: timing.hasHours,
          whenToLeave,
        },
        missesLaterStop,
        visitCheckInPrompt,
        proposal: proposalData,
        otherOptions: [],
        atRiskBookings: risks,
        actions: proposalData ? ['Yes, change it', 'Keep my plan', 'Other options'] : [],
      };
    }
  }

  // ── 3. OFF_ROUTE (> 5 km from every stop today AND from road route) ──────
  // Part A Exclusions: Never send OFF_ROUTE:
  // - before the first stop
  // - when travelling between the hotel and a stop
  // - after the last stop
  // - on a day with a planned transfer between cities
  const firstScheduledStop = enrichedBlocks[0] || null;
  const lastScheduledStop = enrichedBlocks[enrichedBlocks.length - 1] || null;
  const hasAnyResolvedToday = enrichedBlocks.some((b) => b.visited || b.skipped);
  const isBeforeFirstStop = Boolean(
    firstScheduledStop &&
    !hasAnyResolvedToday &&
    firstScheduledStop.startMinutes !== null &&
    relNowMinutes < firstScheduledStop.startMinutes
  );
  const isAfterLastStop = Boolean(
    enrichedBlocks.length > 0 &&
    (unvisitedBlocks.length === 0 ||
      (!unvisitedBlocks.some((b) => b.stillGoing) &&
        lastScheduledStop?.endMinutes !== null &&
        relNowMinutes > lastScheduledStop.endMinutes))
  );

  let hotelTravelCheck = { isHotelTravel: false, osrmFailed: false };
  if (hasValidLoc && !isBeforeFirstStop && !isAfterLastStop && !isInterCityTransferDay) {
    hotelTravelCheck = await detectHotelToStopTravel({
      trip,
      travelBlocks,
      enrichedBlocks,
      location,
      hotelCoords: deps.hotelCoords || trip.hotelLocation || location?.hotelLocation || null,
      relNowMinutes,
      roadRouteFn,
    });
  }

  const offRouteSuppressedReason = isInterCityTransferDay
    ? 'planned_city_transfer'
    : isBeforeFirstStop
    ? 'before_first_stop'
    : isAfterLastStop
    ? 'after_last_stop'
    : hotelTravelCheck.isHotelTravel
    ? 'hotel_to_stop_travel'
    : null;

  let osrmFailedForTrip = Boolean(hotelTravelCheck.osrmFailed);
  if (hasValidLoc && locatedUnvisited.length > 0 && !offRouteSuppressedReason) {
    let minStopDistKm = Infinity;
    for (const blk of locatedUnvisited) {
      const d = haversineKm(location.lat, location.lng, blk.lat, blk.lng);
      if (d < minStopDistKm) minStopDistKm = d;
    }

    if (minStopDistKm > VTM_LIVE_CONFIG.offRouteKm) {
      let onRoadCorridor = false;
      let routeCorridorDistKm = minStopDistKm;

      const routePoints = locatedUnvisited.length >= 2
        ? locatedUnvisited.map((b) => ({ lat: b.lat, lng: b.lng }))
        : [{ lat: location.lat, lng: location.lng }, { lat: locatedUnvisited[0].lat, lng: locatedUnvisited[0].lng }];

      const roadRes = await roadRouteFn(routePoints);
      if (!roadRes.ok || !roadRes.osrmUsed) {
        // Rule 12: Do NOT issue off-route alert when OSRM fails
        osrmFailedForTrip = true;
      } else if (locatedUnvisited.length >= 2) {
        const polyDist = distanceToPolylineKm(location, roadRes.coordinates);
        if (typeof polyDist === 'number') {
          routeCorridorDistKm = polyDist;
          if (polyDist <= VTM_LIVE_CONFIG.offRouteKm) {
            onRoadCorridor = true;
          }
        }
      }

      if (!osrmFailedForTrip && !onRoadCorridor && routeCorridorDistKm > VTM_LIVE_CONFIG.offRouteKm) {
        // Reorder remaining unprotected stops nearest-first from user's location + verify against itinerary rules
        const reordered = validateCandidatePlanAgainstItineraryChecks(
          enrichedBlocks.map((b) => ({ ...b, spotObj: b.spot })),
          dayDate,
          defaultTimeZone,
          nowDate
        );
        const dropLast = enrichedBlocks.filter((b, i) => b.protectedBooking || i < enrichedBlocks.length - 1);
        const risks = findAtRiskBookings(bookingItems, unvisitedBlocks, protectedBlockIds, 30, defaultTimeZone);

        return {
          state: 'OFF_ROUTE',
          priority: 3,
          timeZone: defaultTimeZone,
          localTime: localClock.hhmm,
          sendNotification: !quietHours,
          distanceFromRouteKm: Math.round(routeCorridorDistKm * 10) / 10,
          headline: 'Change of plan?',
          message: `You appear to be ~${Math.round(routeCorridorDistKm * 10) / 10} km away from your planned stops and road route in ${trip.destination?.name || 'your trip'}. Would you like an updated route from your current spot?`,
          proposal: {
            actionType: 'reroute_from_here',
            label: 'Update remaining route from here',
            before: serializeBlocksPreview(enrichedBlocks),
            after: serializeBlocksPreview(reordered),
          },
          otherOptions: [
            {
              actionType: 'drop_last_stop',
              label: 'Drop last unprotected stop & adjust',
              before: serializeBlocksPreview(enrichedBlocks),
              after: serializeBlocksPreview(validateCandidatePlanAgainstItineraryChecks(dropLast, dayDate, defaultTimeZone, nowDate)),
            },
          ],
          visitCheckInPrompt,
          atRiskBookings: risks,
          actions: ['Yes, change it', 'Keep my plan', 'Other options'],
        };
      }
    }
  }

  // ── 4 & 5 & 6: Travel ETA to next eligible stop ──────────────────────────
  const nextStop = eligibleStopsForTiming[0] || null;
  const nextLocated = eligibleStopsForTiming.find((b) => b.hasCoordinates) || null;
  let etaToNextMin = null;
  let distanceToNextKm = null;

  if (hasValidLoc && nextStop && nextStop.hasCoordinates) {
    const tbl = await routingTableFn(
      { lat: location.lat, lng: location.lng },
      [{ key: nextStop.id, lat: nextStop.lat, lng: nextStop.lng }]
    );
    const hit = tbl?.results?.get(nextStop.id);
    if (!tbl?.osrmUsed || !hit || hit.travelTimeMinutes == null) {
      osrmFailedForTrip = true;
    } else {
      etaToNextMin = hit.travelTimeMinutes;
      distanceToNextKm = hit.distanceKm;
    }
  } else if (nextStop?.travelTimeMinutes) {
    etaToNextMin = nextStop.travelTimeMinutes;
  }

  // ── 4. RUNNING_LATE ──────────────────────────────────────────────────────
  // Rule 12:
  // - If plan has no times (!startMinutes && !endMinutes), NEVER mark user late.
  // - If OSRM failed for travel calculation, NEVER send guessed RUNNING_LATE alerts.
  const timedRemaining = eligibleStopsForTiming.filter((b) => b.startMinutes !== null || b.endMinutes !== null);
  if (!osrmFailedForTrip && timedRemaining.length > 0) {
    const checkStop = nextStop && (nextStop.startMinutes !== null || nextStop.endMinutes !== null)
      ? nextStop
      : timedRemaining[0];
    const targetTiming = resolveSpotTimingInfo(checkStop.spot, defaultTimeZone, nowDate);
    const effectiveTravelMin = etaToNextMin ?? 0;
    const predictedArrivalMin = relNowMinutes + effectiveTravelMin;

    const scheduledTargetMin = checkStop.startMinutes ?? checkStop.endMinutes;
    const delayMinutes = Math.max(0, Math.round(predictedArrivalMin - scheduledTargetMin));
    const arrivesAfterClose = targetTiming.hasHours && targetTiming.closesMinutes !== null && predictedArrivalMin > targetTiming.closesMinutes;

    if (delayMinutes >= VTM_LIVE_CONFIG.runningLateMinutes || arrivesAfterClose) {
      // Build 3 remediation options (shorten, drop unprotected, swap with open DB spot)
      const shortenedBlocks = enrichedBlocks.map((b) => {
        if (b.id !== checkStop.id) return b;
        const newStart = Math.max(b.startMinutes ?? relNowMinutes, predictedArrivalMin);
        const newDur = Math.max(30, (b.duration || 60) - 30);
        return {
          ...b,
          startTime: formatHM(newStart),
          endTime: formatHM(newStart + newDur),
          startMinutes: newStart,
          endMinutes: newStart + newDur,
          duration: newDur,
        };
      });

      const dropIdx = enrichedBlocks.findIndex((b) => !b.visited && !b.protectedBooking && (b.id === checkStop.id || arrivesAfterClose));
      const droppedBlocks = dropIdx >= 0
        ? enrichedBlocks.filter((_, i) => i !== dropIdx)
        : enrichedBlocks;

      const openAlt = dbAlternatives.find((alt) => {
        if (isSpotClosedOn(alt, dayDate)) return false;
        const ev = resolveSpotTimingInfo(alt, defaultTimeZone, nowDate);
        if (!ev.hasHours) return false;
        return ev.status === 'OPEN' && (ev.closesMinutes === null || ev.closesMinutes > predictedArrivalMin + 45);
      });

      const swapBlocks = openAlt
        ? enrichedBlocks.map((b) =>
            b.id === checkStop.id && !b.protectedBooking
              ? {
                  ...b,
                  spotId: openAlt.id,
                  title: openAlt.name,
                  spot: openAlt,
                  lat: openAlt.latitude,
                  lng: openAlt.longitude,
                  startTime: formatHM(predictedArrivalMin),
                  endTime: formatHM(predictedArrivalMin + (openAlt.visitDurationMinutes || 60)),
                  duration: openAlt.visitDurationMinutes || 60,
                }
              : b
          )
        : null;

      const dropOption = {
        actionType: 'drop_stop',
        label: dropIdx >= 0 ? `Drop ${enrichedBlocks[dropIdx].title} and stay on time` : 'Keep protected booking only',
        before: serializeBlocksPreview(enrichedBlocks),
        after: serializeBlocksPreview(validateCandidatePlanAgainstItineraryChecks(droppedBlocks.map((b) => ({ ...b, spotObj: b.spot })), dayDate, defaultTimeZone, nowDate)),
      };
      const shortenOption = {
        actionType: 'shorten_stop',
        label: `Shorten ${checkStop.title} by 30 min`,
        before: serializeBlocksPreview(enrichedBlocks),
        after: serializeBlocksPreview(validateCandidatePlanAgainstItineraryChecks(shortenedBlocks.map((b) => ({ ...b, spotObj: b.spot })), dayDate, defaultTimeZone, nowDate)),
      };
      const swapOption = swapBlocks
        ? {
            actionType: 'swap_stop',
            label: `Swap ${checkStop.title} for open ${openAlt.name}`,
            before: serializeBlocksPreview(enrichedBlocks),
            after: serializeBlocksPreview(validateCandidatePlanAgainstItineraryChecks(swapBlocks.map((b) => ({ ...b, spotObj: b.spot })), dayDate, defaultTimeZone, nowDate)),
          }
        : null;

      const primary = checkStop.protectedBooking
        ? shortenOption
        : arrivesAfterClose && swapOption
        ? swapOption
        : arrivesAfterClose
        ? dropOption
        : shortenOption;

      const others = [shortenOption, swapOption, dropOption].filter((o) => o && o.actionType !== primary.actionType);
      const risks = findAtRiskBookings(bookingItems, unvisitedBlocks, protectedBlockIds, Math.max(delayMinutes, 20), defaultTimeZone);

      const reasonMsg = arrivesAfterClose
        ? `Heading to **${checkStop.title}** now puts arrival near ${formatHM(predictedArrivalMin)}, after closing (${targetTiming.closesAt}).`
        : `You're ~${delayMinutes} min behind schedule for **${checkStop.title}** (scheduled ${checkStop.startTime}).`;

      return {
        state: 'RUNNING_LATE',
        priority: 4,
        timeZone: defaultTimeZone,
        localTime: localClock.hhmm,
        delayMinutes,
        arrivesAfterClosing: arrivesAfterClose,
        sendNotification: !quietHours,
        headline: arrivesAfterClose ? `${checkStop.title} closes soon` : `Running ${delayMinutes} min behind`,
        message: `${reasonMsg} Want to adjust today's plan?`,
        proposal: primary,
        otherOptions: others,
        visitCheckInPrompt,
        offRouteSuppressedReason,
        atRiskBookings: risks,
        actions: ['Yes, change it', 'Keep my plan', 'Other options'],
      };
    }
  }

  // ── 5. FREE_TIME (>= 45 min before next stop, or day with no stops) ──────
  const nextTimed = eligibleStopsForTiming.find((b) => b.startMinutes !== null && b.startMinutes >= relNowMinutes) || null;
  const isNoStopsDay = enrichedBlocks.length === 0;
  const freeGapMinutes = isNoStopsDay
    ? 120
    : nextTimed
    ? nextTimed.startMinutes - relNowMinutes - (etaToNextMin || 0)
    : 0;

  if (isNoStopsDay || freeGapMinutes >= VTM_LIVE_CONFIG.freeTimeMinutes) {
    let suggestions = [];
    if (hasValidLoc || trip.destination?.name) {
      try {
        const res = await searchNearbyFn({
          category: 'food',
          anchor: hasValidLoc ? 'current_location' : 'named_place',
          place_name: hasValidLoc ? undefined : trip.destination?.name,
          open_now: true,
          userId: deps.userId || trip.userId || null,
          now: nowDate,
          incomingLocation: hasValidLoc ? { ...location, timestamp: nowDate.toISOString() } : undefined,
          ctx: {
            trip,
            destinationId: trip.destinationId,
            destinationName: trip.destination?.name,
            nextBlock: nextTimed,
          },
          routingTableFn,
          skipQuotaCheck: true,
        });
        suggestions = sortSuggestionsOpenFirst(
          (res?.cards || [])
            .filter((c) => !c.travelTimeMinutes || c.travelTimeMinutes * 2 + 25 <= freeGapMinutes)
        ).slice(0, VTM_LIVE_CONFIG.resultsPerAnswer || 3);
      } catch {
        suggestions = [];
      }
    }

    const gapLabel = isNoStopsDay ? 'an open day with no scheduled stops' : `${Math.round(freeGapMinutes)} minutes free before ${nextTimed.title} (${nextTimed.startTime})`;
    return {
      state: 'FREE_TIME',
      priority: 5,
      timeZone: defaultTimeZone,
      localTime: localClock.hhmm,
      freeMinutes: Math.round(freeGapMinutes),
      isNoStopsDay,
      sendNotification: suggestions.length > 0 && !quietHours,
      headline: isNoStopsDay ? 'Free day ahead' : `${Math.round(freeGapMinutes)} min free gap`,
      message: suggestions.length > 0
        ? formatOpenAwareSuggestionCopy(suggestions, `You have ${gapLabel}.`)
        : `You have ${gapLabel}. Showing your plan without extra suggestions (no matching verified nearby places in our database right now).`,
      suggestions,
      noNearbySuggestions: suggestions.length === 0,
      visitCheckInPrompt,
      offRouteSuppressedReason,
      otherOptions: [],
      atRiskBookings: [],
      actions: [],
    };
  }

  // ── 6. ON_TRACK (no notification!) ───────────────────────────────────────
  const targetForTrack = nextStop || nextLocated;
  let arrivalLabel = null;
  if (targetForTrack) {
    if (etaToNextMin !== null && !osrmFailedForTrip) {
      arrivalLabel = formatHM(relNowMinutes + etaToNextMin);
    } else if (targetForTrack.startTime) {
      arrivalLabel = targetForTrack.startTime;
    }
  }
  const trackTiming = targetForTrack?.spot ? resolveSpotTimingInfo(targetForTrack.spot, defaultTimeZone, nowDate) : null;

  return {
    state: 'ON_TRACK',
    priority: 6,
    timeZone: defaultTimeZone,
    localTime: localClock.hhmm,
    osrmUnavailable: osrmFailedForTrip,
    sendNotification: false,
    headline: targetForTrack ? `On track for ${targetForTrack.title}` : 'On track today',
    message: targetForTrack
      ? `Next up: **${targetForTrack.title}**${arrivalLabel ? ` (est. arrival ${arrivalLabel})` : ''}.${trackTiming && !trackTiming.hasHours ? ' Please confirm timings.' : ''}${osrmFailedForTrip ? ' Live road ETA unavailable right now — showing scheduled plan.' : ''}`
      : visitCheckInPrompt
      ? `Today's scheduled window has wrapped up. Let us know if you visited **${visitCheckInPrompt.stopTitle}**.`
      : 'All planned stops for today are complete. Enjoy your evening!',
    nextStop: targetForTrack
      ? {
          blockId: targetForTrack.id,
          spotId: targetForTrack.spotId,
          title: targetForTrack.title,
          startTime: targetForTrack.startTime,
          predictedArrival: arrivalLabel,
          distanceKm: distanceToNextKm,
          travelTimeMinutes: osrmFailedForTrip ? null : etaToNextMin,
          timingsText: trackTiming ? trackTiming.label : 'Please confirm timings',
        }
      : null,
    suggestions: [],
    otherOptions: [],
    visitCheckInPrompt,
    offRouteSuppressedReason,
    atRiskBookings: [],
    actions: [],
  };
}

/**
 * Full server orchestration:
 * - Resolves owner location (never relies on a member's location to evaluate the trip).
 * - Enforces paid tier via checkTripFeatureAccess (`PRO` or attached `TripPass`).
 * - Applies same-day skip suppression and includes latest undoable snapshot.
 */
async function evaluateLiveTripForUser({
  userId,
  tripId = null,
  location = null,
  now = new Date(),
  skipTierGate = false,
  forceNoActiveTrip = false,
  deps = {},
}) {
  const nowDate = now instanceof Date ? now : new Date(now);

  let trip = null;
  if (!forceNoActiveTrip) {
    const baseWhere = tripId
      ? { id: tripId, ...VTM_LIVE_CONFIG.getDemoFilter(), OR: [{ userId }, { members: { some: { userId } } }] }
      : { ...VTM_LIVE_CONFIG.getDemoFilter(), status: 'ONGOING', OR: [{ userId }, { members: { some: { userId } } }] };

    trip = await prisma.trip.findFirst({
      where: baseWhere,
      orderBy: { updatedAt: 'desc' },
      include: {
        destination: { select: { id: true, name: true, state: { select: { name: true, country: true } } } },
        bookings: {
          where: { status: { in: ['PAID', 'ACCEPTED'] } },
          include: { activity: { select: { id: true, name: true } } },
        },
        externalBookings: { where: { status: 'CONFIRMED' } },
        liveLocation: true,
        itineraryDays: {
          orderBy: { dayNumber: 'asc' },
          include: {
            newSlots: {
              orderBy: { position: 'asc' },
              include: {
                blocks: {
                  orderBy: { orderIndex: 'asc' },
                  include: {
                    spot: true,
                    fromSpot: { select: { id: true, destinationId: true } },
                    toSpot: { select: { id: true, destinationId: true } },
                  },
                },
              },
            },
          },
        },
        tripDays: {
          orderBy: { dayNumber: 'asc' },
          include: {
            itineraryItems: {
              orderBy: { orderIndex: 'asc' },
              include: { travelSpot: true, activity: true },
            },
          },
        },
      },
    });
  }

  // Tier check for Live Trip Help (Free users can use nearby search, NOT paid live trip help)
  if (trip && !skipTierGate && VTM_LIVE_CONFIG.tierSplit?.liveTripHelp === 'PAID') {
    const { checkTripFeatureAccess } = require('./entitlement.service');
    const gate = await checkTripFeatureAccess(userId, trip.id, 'Live Trip Help');
    if (!gate.allowed) {
      return {
        ok: false,
        status: gate.status,
        ...gate.body,
      };
    }
  }

  let spotVisits = [];
  if (trip) {
    spotVisits = await prisma.spotVisit.findMany({
      where: { userId: trip.userId, tripId: trip.id },
      select: { spotId: true },
    });
    trip.spotVisits = spotVisits;
  }

  // Group trip rule: Live trip help MUST use ONLY the trip owner's location
  let effectiveLocation = null;
  const resolvedDeps = { userId, ...deps };
  if (trip && !resolvedDeps.hotelCoords && trip.destinationId) {
    const hotelBooking = (trip.externalBookings || []).find(
      (eb) => eb.status === 'CONFIRMED' && (eb.type === 'HOTEL' || eb.type === 'HOSTEL') && eb.title
    );
    if (hotelBooking?.title) {
      const firstWord = hotelBooking.title.trim().split(/\s+/)[0];
      if (firstWord && firstWord.length >= 3) {
        const stayMatch = await prisma.exclusiveListing.findFirst({
          where: {
            destinationId: trip.destinationId,
            isActive: true,
            verifiedAt: { not: null },
            ...VTM_LIVE_CONFIG.getDemoFilter(),
            name: { contains: firstWord, mode: 'insensitive' },
          },
          select: { latitude: true, longitude: true },
        }).catch(() => null);
        if (stayMatch && isValidCoord(stayMatch.latitude, stayMatch.longitude)) {
          resolvedDeps.hotelCoords = { lat: stayMatch.latitude, lng: stayMatch.longitude };
        }
      }
    }
  }

  if (trip) {
    const isOwner = trip.userId === userId;
    if (isOwner && location && isValidCoord(location.lat, location.lng)) {
      effectiveLocation = location;
    } else if (trip.liveLocation && isValidCoord(trip.liveLocation.latitude, trip.liveLocation.longitude)) {
      const ageMin = (nowDate.getTime() - new Date(trip.liveLocation.updatedAt).getTime()) / 60000;
      if (ageMin <= VTM_LIVE_CONFIG.locationStaleMinutes) {
        effectiveLocation = {
          lat: trip.liveLocation.latitude,
          lng: trip.liveLocation.longitude,
          accuracy: trip.liveLocation.accuracy,
          timestamp: trip.liveLocation.capturedAt,
        };
      }
    }
  } else if (location && isValidCoord(location.lat, location.lng)) {
    effectiveLocation = location;
  }

  const evalResult = await evaluate_trip_state(trip, effectiveLocation, nowDate, resolvedDeps);

  // Check same-day skip suppression
  let suppressedToday = false;
  let undoableSnapshot = null;
  if (trip) {
    const localClock = getLocalClock(evalResult.timeZone || 'Asia/Kolkata', nowDate);
    if (VTM_LIVE_CONFIG.skipRepeatSameDay && evalResult.proposal?.actionType) {
      const startOfDayUtc = new Date(`${localClock.isoDate}T00:00:00.000Z`);
      const skipped = await prisma.analyticsEvent.findFirst({
        where: {
          userId,
          tripId: trip.id,
          eventType: 'vtm_live_suggestion_skipped',
          createdAt: { gte: startOfDayUtc },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (skipped?.metadata?.state === evalResult.state) {
        suppressedToday = true;
      }
    }

    undoableSnapshot = await prisma.vtmPlanSnapshot.findFirst({
      where: { tripId: trip.id, undoneAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, actionType: true, summary: true, createdAt: true },
    });
  }

  return {
    ok: true,
    tripId: trip?.id || null,
    tripTitle: trip?.title || null,
    usedOwnerLocationOnly: Boolean(trip),
    suppressedToday,
    undoableSnapshot,
    ...evalResult,
  };
}

/**
 * Transactionally apply an approved live proposal and persist a VtmPlanSnapshot for Undo.
 * Refuses unless confirmed === true. Never modifies/deletes protected paid bookings.
 */
async function applyLiveProposal({ userId, tripId, proposal, confirmed = false }) {
  if (!confirmed) {
    return { ok: false, status: 400, code: 'CONFIRMATION_REQUIRED', error: 'User confirmation ("Yes, change it") is required before changing an itinerary.' };
  }
  if (!tripId || !proposal || !Array.isArray(proposal.after)) {
    return { ok: false, status: 400, error: 'Invalid proposal payload.' };
  }

  const trip = await prisma.trip.findFirst({
    where: { id: tripId, OR: [{ userId }, { members: { some: { userId } } }] },
    include: {
      bookings: { where: { status: { in: ['PAID', 'ACCEPTED'] } }, include: { activity: { select: { name: true } } } },
      externalBookings: { where: { status: 'CONFIRMED' } },
      itineraryDays: {
        orderBy: { dayNumber: 'asc' },
        include: {
          newSlots: {
            orderBy: { position: 'asc' },
            include: { blocks: { orderBy: { orderIndex: 'asc' } } },
          },
        },
      },
    },
  });
  if (!trip) return { ok: false, status: 404, error: 'Trip not found.' };

  if (VTM_LIVE_CONFIG.tierSplit?.liveTripHelp === 'PAID') {
    const { checkTripFeatureAccess } = require('./entitlement.service');
    const gate = await checkTripFeatureAccess(userId, trip.id, 'Live Trip Help');
    if (!gate.allowed) return { ok: false, status: gate.status, ...gate.body };
  }

  const defaultTz = getDestinationTimezone({ destinationName: trip?.destination?.name });
  const selected = selectActiveDayAndBlocks(trip, getLocalClock(defaultTz, new Date()));
  const targetDay = selected.activeDay || trip.itineraryDays[0];
  if (!targetDay || !targetDay.newSlots?.length) {
    return { ok: false, status: 400, error: 'No Block-based itinerary day available to update.' };
  }

  const allBeforeBlocks = [];
  for (const s of targetDay.newSlots) {
    for (const b of s.blocks || []) {
      allBeforeBlocks.push({
        id: b.id,
        slotId: s.id,
        slotType: s.slotType,
        blockType: b.blockType,
        spotId: b.spotId,
        title: b.title,
        description: b.description,
        startTime: b.startTime,
        endTime: b.endTime,
        duration: b.duration,
        orderIndex: b.orderIndex,
        metadata: b.metadata || {},
      });
    }
  }

  const { protectedBlockIds } = collectProtectedBookings(trip, targetDay.dayNumber, allBeforeBlocks);
  const afterIds = new Set(proposal.after.map((a) => a.id).filter(Boolean));
  for (const protId of protectedBlockIds) {
    const orig = allBeforeBlocks.find((b) => b.id === protId);
    if (orig && orig.blockType !== 'TRAVEL' && !afterIds.has(protId)) {
      return {
        ok: false,
        status: 400,
        code: 'PAID_BOOKING_PROTECTED',
        error: `Cannot automatically remove or cancel paid booking "${orig.title}".`,
      };
    }
  }

  const slotByType = new Map(targetDay.newSlots.map((s) => [s.slotType, s]));

  const result = await prisma.$transaction(async (tx) => {
    const snapshot = await tx.vtmPlanSnapshot.create({
      data: {
        tripId: trip.id,
        dayId: targetDay.id,
        userId,
        state: proposal.state || 'RUNNING_LATE',
        actionType: proposal.actionType || 'live_replan',
        summary: proposal.label || 'Live trip adjustment',
        beforeSlotsJson: allBeforeBlocks,
        afterSlotsJson: proposal.after,
      },
    });

    await tx.block.deleteMany({
      where: { slotId: { in: targetDay.newSlots.map((s) => s.id) }, blockType: { not: 'TRAVEL' } },
    });

    let order = 0;
    for (const item of proposal.after) {
      const targetSlot = slotByType.get(item.slotType || 'AFTERNOON') || targetDay.newSlots[0];
      await tx.block.create({
        data: {
          slotId: targetSlot.id,
          blockType: 'SPOT',
          spotId: item.spotId || null,
          title: item.title,
          startTime: item.startTime || null,
          endTime: item.endTime || null,
          duration: item.duration || 60,
          orderIndex: order++,
          metadata: { liveAdjusted: true, snapshotId: snapshot.id },
        },
      });
    }

    return snapshot;
  });

  await trackEvent({
    userId,
    tripId: trip.id,
    eventType: 'vtm_live_suggestion_accepted',
    metadata: { state: proposal.state || 'UNKNOWN', actionType: proposal.actionType || 'live_replan' },
  });

  return {
    ok: true,
    applied: true,
    snapshotId: result.id,
    message: 'Plan updated across mobile and browser. Tap Undo anytime to revert.',
  };
}

/**
 * Restore exact blocks from beforeSlotsJson and mark snapshot undone.
 */
async function undoLiveChange({ userId, tripId, snapshotId = null }) {
  const snapshot = snapshotId
    ? await prisma.vtmPlanSnapshot.findFirst({ where: { id: snapshotId, tripId, undoneAt: null } })
    : await prisma.vtmPlanSnapshot.findFirst({ where: { tripId, undoneAt: null }, orderBy: { createdAt: 'desc' } });

  if (!snapshot) {
    return { ok: false, status: 404, error: 'Nothing left to undo.' };
  }

  const day = await prisma.itineraryDay.findUnique({
    where: { id: snapshot.dayId },
    include: { newSlots: true },
  });
  if (!day) return { ok: false, status: 404, error: 'Itinerary day not found.' };

  const beforeBlocks = Array.isArray(snapshot.beforeSlotsJson) ? snapshot.beforeSlotsJson : [];
  const slotById = new Map(day.newSlots.map((s) => [s.id, s]));
  const slotByType = new Map(day.newSlots.map((s) => [s.slotType, s]));

  await prisma.$transaction(async (tx) => {
    await tx.block.deleteMany({
      where: { slotId: { in: day.newSlots.map((s) => s.id) }, blockType: { not: 'TRAVEL' } },
    });

    for (const blk of beforeBlocks) {
      if (blk.blockType === 'TRAVEL') continue;
      const targetSlot = slotById.get(blk.slotId) || slotByType.get(blk.slotType) || day.newSlots[0];
      if (!targetSlot) continue;
      await tx.block.create({
        data: {
          slotId: targetSlot.id,
          blockType: blk.blockType || 'SPOT',
          spotId: blk.spotId || null,
          title: blk.title,
          description: blk.description || null,
          startTime: blk.startTime || null,
          endTime: blk.endTime || null,
          duration: blk.duration || 60,
          orderIndex: blk.orderIndex || 0,
          metadata: blk.metadata || {},
        },
      });
    }

    await tx.vtmPlanSnapshot.update({
      where: { id: snapshot.id },
      data: { undoneAt: new Date() },
    });
  });

  await trackEvent({
    userId,
    tripId,
    eventType: 'vtm_live_suggestion_undone',
    metadata: { actionType: snapshot.actionType },
  });

  return {
    ok: true,
    undone: true,
    snapshotId: snapshot.id,
    message: 'Previous plan restored across mobile and browser.',
  };
}

async function skipLiveSuggestion({ userId, tripId, state, actionType }) {
  if (!tripId || !state) return { ok: false, status: 400, error: 'tripId and state are required.' };
  await trackEvent({
    userId,
    tripId,
    eventType: 'vtm_live_suggestion_skipped',
    metadata: { state, actionType: actionType || 'none' },
  });
  return {
    ok: true,
    skipped: true,
    suppressedToday: Boolean(VTM_LIVE_CONFIG.skipRepeatSameDay),
    message: 'Okay, keeping your plan as is for today.',
  };
}

async function recordVisitCheckIn({ userId, tripId, blockId, spotId = null, response }) {
  const normalized = String(response || '').trim().toLowerCase().replace(/\s+/g, '_');
  const mapStatus = {
    yes: 'visited',
    visited: 'visited',
    skipped: 'skipped',
    skip: 'skipped',
    still_going: 'still_going',
  };
  const visitStatus = mapStatus[normalized];
  if (!visitStatus) {
    return { ok: false, status: 400, error: 'response must be Yes, Skipped, or Still going.' };
  }
  if (!tripId || !blockId) {
    return { ok: false, status: 400, error: 'tripId and blockId are required.' };
  }

  const trip = await prisma.trip.findFirst({
    where: { id: tripId, OR: [{ userId }, { members: { some: { userId } } }] },
    select: { id: true, userId: true },
  });
  if (!trip) return { ok: false, status: 404, error: 'Trip not found.' };

  const block = await prisma.block.findFirst({
    where: { id: blockId, slot: { day: { tripId: trip.id } } },
    select: { id: true, title: true, spotId: true, metadata: true },
  });
  if (!block) return { ok: false, status: 404, error: 'Itinerary stop not found.' };

  const targetSpotId = spotId || block.spotId || null;
  const currentMeta = block.metadata && typeof block.metadata === 'object' ? block.metadata : {};
  const nextMeta = {
    ...currentMeta,
    visitStatus,
    visitUpdatedAt: new Date().toISOString(),
  };

  if (visitStatus === 'visited' && targetSpotId) {
    const existing = await prisma.spotVisit.findFirst({
      where: { userId: trip.userId, spotId: targetSpotId, tripId: trip.id },
    });
    if (!existing) {
      await prisma.spotVisit.create({
        data: { userId: trip.userId, spotId: targetSpotId, tripId: trip.id },
      });
    }
  }

  await prisma.block.update({
    where: { id: block.id },
    data: { metadata: nextMeta },
  });

  await trackEvent({
    userId,
    tripId: trip.id,
    eventType: 'vtm_live_visit_checkin',
    metadata: { visitStatus, hasSpotId: Boolean(targetSpotId) },
  });

  return {
    ok: true,
    visitStatus,
    blockId: block.id,
    stopTitle: block.title,
    message:
      visitStatus === 'visited'
        ? `Marked ${block.title} as visited.`
        : visitStatus === 'skipped'
        ? `Marked ${block.title} as skipped for today.`
        : `Okay — keeping ${block.title} active on your route.`,
  };
}

module.exports = {
  evaluate_trip_state,
  evaluateTripState: evaluate_trip_state,
  evaluateLiveTripForUser,
  applyLiveProposal,
  undoLiveChange,
  skipLiveSuggestion,
  recordVisitCheckIn,
  isQuietHoursInZone,
};
