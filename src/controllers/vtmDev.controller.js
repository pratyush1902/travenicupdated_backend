const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const { validateLocationPayload, upsertTripLiveLocation, deleteUserLocations } = require('../services/location.service');
const { getDestinationTimezone } = require('../utils/destinationTimezone');

function getHmInTimezone(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || 'Asia/Kolkata',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(date);
    const h = parts.find((p) => p.type === 'hour')?.value || '09';
    const m = parts.find((p) => p.type === 'minute')?.value || '15';
    return `${h === '24' ? '00' : h}:${m}`;
  } catch {
    return '09:15';
  }
}

/**
 * In DEMO_MODE on demo trips only, mark stops whose scheduled window ended
 * strictly before the simulated preset time as visited so running_late,
 * free_time, and on_track evaluate the right target stop cleanly.
 */
async function syncDemoSimulatorVisits(userId, trip, presetName, simDate, timeZone) {
  if (!trip?.isDemo || !userId || !trip?.id) return;
  const currentHm = getHmInTimezone(simDate, timeZone);
  const currentMin = parseHmToMin(currentHm);
  const day1 = (trip.itineraryDays || [])[0];
  const orderedBlocks = (day1?.newSlots || []).flatMap((s) => s.blocks || []);

  await prisma.spotVisit.deleteMany({ where: { userId, tripId: trip.id } }).catch(() => {});

  // At Stop / Off Route at trip start keeps all stops unvisited
  if (presetName === 'at_stop' || presetName === 'off_route' || currentMin === null) return;

  const toMarkSpotIds = [];
  for (const blk of orderedBlocks) {
    if (blk.blockType === 'TRAVEL' || blk.blockType === 'FREE_TIME' || !blk.spotId) continue;
    const endMin = parseHmToMin(blk.endTime);
    if (endMin !== null && endMin <= currentMin) {
      toMarkSpotIds.push(blk.spotId);
    }
  }
  for (const spotId of [...new Set(toMarkSpotIds)]) {
    await prisma.spotVisit.create({
      data: { userId, tripId: trip.id, spotId, visitedAt: simDate },
    }).catch(() => {});
  }
}

function localDateStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function ensureDevelopment(res) {
  if (process.env.NODE_ENV === 'production') {
    res.status(404).json({ error: 'Not found.' });
    return false;
  }
  return true;
}

async function ensureDemoAccount(req, res) {
  if (!ensureDevelopment(res)) return null;
  if (!VTM_LIVE_CONFIG.isDemoModeEnabled()) {
    res.status(404).json({ error: 'Simulator is disabled when DEMO_MODE is off.' });
    return null;
  }
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return null;
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, isDemo: true },
  });
  const isDemoAccount = Boolean(
    user && (user.isDemo === true || String(user.email || '').toLowerCase() === 'demo@travenic.com')
  );
  if (!isDemoAccount) {
    res.status(403).json({ error: 'Simulator endpoints are restricted to the demo account.' });
    return null;
  }
  return user;
}

function buildIsoForTimeInTimezone(hhmm, timeZone, baseDate = new Date()) {
  const parts = String(hhmm || '10:00').split(':').map(Number);
  const targetH = Number.isFinite(parts[0]) ? parts[0] : 10;
  const targetM = Number.isFinite(parts[1]) ? parts[1] : 0;

  // Format date parts in target timezone and construct exact UTC instant for target local HH:MM
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const datePart = fmt.format(baseDate); // YYYY-MM-DD
  // Determine offset by comparing naive UTC render in timezone
  const approxUtc = new Date(`${datePart}T${String(targetH).padStart(2, '0')}:${String(targetM).padStart(2, '0')}:00.000Z`);
  const tzRender = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(approxUtc);
  const [rDate, rTime] = tzRender.split(' ');
  const [rh, rm] = rTime.split(':').map(Number);
  const renderedUtc = Date.UTC(
    Number(rDate.slice(0, 4)),
    Number(rDate.slice(5, 7)) - 1,
    Number(rDate.slice(8, 10)),
    rh === 24 ? 0 : rh,
    rm,
    0
  );
  const diffMs = renderedUtc - approxUtc.getTime();
  return new Date(approxUtc.getTime() - diffMs).toISOString();
}

function parseHmToMin(hm) {
  if (!hm || !/^\d{1,2}:\d{2}$/.test(hm)) return null;
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}

function minToHm(totalMin) {
  const m = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

async function resolveSimulatorTrip(userId, tripId) {
  const whereBase = tripId
    ? { id: tripId, isDemo: true, ...VTM_LIVE_CONFIG.getDemoFilter(), OR: [{ userId }, { members: { some: { userId } } }] }
    : { isDemo: true, ...VTM_LIVE_CONFIG.getDemoFilter(), OR: [{ userId }, { members: { some: { userId } } }], status: 'ONGOING' };

  const trip = await prisma.trip.findFirst({
    where: whereBase,
    include: {
      destination: { select: { id: true, name: true, state: { select: { name: true, country: true } } } },
      itineraryDays: {
        orderBy: { dayNumber: 'asc' },
        include: {
          destination: { select: { id: true, name: true } },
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
      },
    },
  });
  return trip;
}

function buildPresetsForTrip(trip, baseNow = new Date()) {
  const destName = trip?.destination?.name || 'Sunridge Valley';
  const timeZone = getDestinationTimezone({ destinationName: destName, country: trip?.destination?.state?.country });
  const days = trip?.itineraryDays || [];
  const todayStr = localDateStr(baseNow);
  const todayDay =
    days.find((d) => d.date && d.date.toISOString().slice(0, 10) === todayStr) || days[0] || null;

  const blocks = [];
  for (const slot of todayDay?.newSlots || []) {
    for (const b of slot.blocks || []) {
      if (b.blockType === 'TRAVEL' || b.blockType === 'FREE_TIME') continue;
      if (b.spot && typeof b.spot.latitude === 'number' && typeof b.spot.longitude === 'number') {
        blocks.push({
          id: b.id,
          title: b.title,
          startTime: b.startTime,
          endTime: b.endTime,
          lat: b.spot.latitude,
          lng: b.spot.longitude,
        });
      }
    }
  }

  const firstStop = blocks[0] || { title: 'Sample Stop', startTime: '09:00', endTime: '10:30', lat: 27.3314, lng: 88.6138 };
  const secondStop = blocks[1] || { title: 'Next Stop', startTime: '11:00', endTime: '12:30', lat: firstStop.lat + 0.013, lng: firstStop.lng + 0.011 };
  const thirdStop = blocks[2] || secondStop;

  // Find a 45+ min gap between consecutive blocks if one exists
  let freeTimeHm = '13:00';
  let onTrackHm = '10:45';
  let lateHm = '11:35';
  if (firstStop.endTime && secondStop.startTime) {
    const fEnd = parseHmToMin(firstStop.endTime);
    const sStart = parseHmToMin(secondStop.startTime);
    if (fEnd !== null && sStart !== null && sStart - fEnd >= 45) {
      freeTimeHm = minToHm(fEnd + 10);
    } else if (secondStop.endTime && thirdStop.startTime) {
      const sEnd = parseHmToMin(secondStop.endTime);
      const tStart = parseHmToMin(thirdStop.startTime);
      if (sEnd !== null && tStart !== null && tStart - sEnd >= 45) {
        freeTimeHm = minToHm(sEnd + 15);
      }
    }
  }
  if (secondStop.startTime) {
    const sStart = parseHmToMin(secondStop.startTime);
    if (sStart !== null) {
      onTrackHm = minToHm(sStart - 15);
      lateHm = minToHm(sStart + 30);
    }
  }
  const atStopHm = firstStop.startTime ? minToHm((parseHmToMin(firstStop.startTime) || 540) + 15) : '09:15';

  return {
    timeZone,
    destinationName: destName,
    presets: {
      at_stop: {
        label: 'At stop',
        lat: firstStop.lat,
        lng: firstStop.lng,
        accuracy: 12,
        hm: atStopHm,
        simulatedNow: buildIsoForTimeInTimezone(atStopHm, timeZone, baseNow),
        description: `Placed within 15m of ${firstStop.title}`,
      },
      off_route: {
        label: 'Off route',
        lat: Number((firstStop.lat + 0.08).toFixed(5)), // ~8.9 km north (strictly > 5 km off route)
        lng: Number((firstStop.lng + 0.06).toFixed(5)),
        accuracy: 15,
        hm: atStopHm,
        simulatedNow: buildIsoForTimeInTimezone(atStopHm, timeZone, baseNow),
        description: `~10.7 km away from all stops today`,
      },
      running_late: {
        label: 'Running late',
        lat: Number(((firstStop.lat + secondStop.lat) / 2 + 0.008).toFixed(5)),
        lng: Number(((firstStop.lng + secondStop.lng) / 2).toFixed(5)),
        accuracy: 15,
        hm: lateHm,
        simulatedNow: buildIsoForTimeInTimezone(lateHm, timeZone, baseNow),
        description: `30 min past ${secondStop.title} start time (${secondStop.startTime || 'scheduled'})`,
      },
      free_time: {
        label: 'Free time',
        lat: Number(((firstStop.lat + secondStop.lat) / 2).toFixed(5)),
        lng: Number(((firstStop.lng + secondStop.lng) / 2).toFixed(5)),
        accuracy: 15,
        hm: freeTimeHm,
        simulatedNow: buildIsoForTimeInTimezone(freeTimeHm, timeZone, baseNow),
        description: `Inside >=45 min free window (${freeTimeHm})`,
      },
      on_track: {
        label: 'On track',
        lat: Number(((firstStop.lat + secondStop.lat) / 2).toFixed(5)),
        lng: Number(((firstStop.lng + secondStop.lng) / 2).toFixed(5)),
        accuracy: 15,
        hm: onTrackHm,
        simulatedNow: buildIsoForTimeInTimezone(onTrackHm, timeZone, baseNow),
        description: `15 min ahead of ${secondStop.title}`,
      },
      no_active_trip: {
        label: 'No active trip',
        lat: firstStop.lat,
        lng: firstStop.lng,
        accuracy: 15,
        hm: freeTimeHm,
        simulatedNow: buildIsoForTimeInTimezone(freeTimeHm, timeZone, baseNow),
        noTrip: true,
        description: 'Evaluates state without an active trip',
      },
    },
  };
}

async function getSimulatorPresets(req, res) {
  const demoUser = await ensureDemoAccount(req, res);
  if (!demoUser) return;
  try {
    const userId = req.user.userId;
    const trip = await resolveSimulatorTrip(userId, req.query?.tripId ? String(req.query.tripId) : null);
    const data = buildPresetsForTrip(trip);
    return res.status(200).json({
      devOnly: true,
      tripId: trip?.id || null,
      tripTitle: trip?.title || null,
      ...data,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Could not build simulator presets.' });
  }
}

async function applySimulatedState(req, res) {
  const demoUser = await ensureDemoAccount(req, res);
  if (!demoUser) return;
  try {
    const userId = req.user.userId;
    const {
      tripId = null,
      preset = null,
      lat = null,
      lng = null,
      accuracy = 15,
      simulatedNow = null,
      hm = null,
      reset = false,
      noTrip = false,
    } = req.body || {};

    if (reset) {
      await deleteUserLocations(userId, tripId || null);
      return res.status(200).json({ reset: true, message: 'Cleared simulated location.' });
    }

    const trip = noTrip || preset === 'no_active_trip' ? null : await resolveSimulatorTrip(userId, tripId);
    const presetBundle = buildPresetsForTrip(trip);
    const chosenPreset = preset && presetBundle.presets[preset] ? presetBundle.presets[preset] : null;

    const finalLat = typeof lat === 'number' ? lat : chosenPreset ? chosenPreset.lat : 27.3314;
    const finalLng = typeof lng === 'number' ? lng : chosenPreset ? chosenPreset.lng : 88.6138;
    const finalNow = simulatedNow
      ? new Date(simulatedNow)
      : hm
      ? new Date(buildIsoForTimeInTimezone(hm, presetBundle.timeZone))
      : chosenPreset
      ? new Date(chosenPreset.simulatedNow)
      : new Date();

    const locPayload = {
      lat: finalLat,
      lng: finalLng,
      accuracy: typeof accuracy === 'number' ? accuracy : 15,
      timestamp: finalNow.toISOString(),
    };

    const validation = validateLocationPayload(locPayload, { now: finalNow });
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    // Store owner location + sync demo checkpoint visits for active demo trip
    if (trip && trip.isDemo && preset) {
      await syncDemoSimulatorVisits(userId, trip, preset, finalNow, presetBundle.timeZone);
    }
    if (trip && trip.userId === userId) {
      await upsertTripLiveLocation({
        userId,
        tripId: trip.id,
        lat: finalLat,
        lng: finalLng,
        accuracy: locPayload.accuracy,
        timestamp: locPayload.timestamp,
        areaConfirmed: true,
        clientPlatform: 'mobile',
        now: finalNow,
      }).catch(() => {});
    }

    // If Part 3 tripState.service exists, evaluate immediately too
    let liveEvaluation = null;
    try {
      const { evaluateLiveTripForUser } = require('../services/tripState.service');
      if (typeof evaluateLiveTripForUser === 'function') {
        liveEvaluation = await evaluateLiveTripForUser({
          userId,
          tripId: trip?.id || null,
          location: locPayload,
          now: finalNow,
          skipTierGate: true,
          forceNoActiveTrip: Boolean(noTrip || preset === 'no_active_trip'),
        });
      }
    } catch {
      // tripState.service added in Part 3
    }

    return res.status(200).json({
      devOnly: true,
      preset: preset || 'custom',
      timeZone: presetBundle.timeZone,
      simulatedLocation: locPayload,
      simulatedNow: finalNow.toISOString(),
      tripId: trip?.id || null,
      liveEvaluation,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Simulator execution failed.' });
  }
}

module.exports = {
  getSimulatorPresets,
  applySimulatedState,
  buildPresetsForTrip,
  buildIsoForTimeInTimezone,
};
