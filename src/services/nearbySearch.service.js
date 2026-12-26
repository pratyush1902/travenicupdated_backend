const axios = require('axios');
const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const logger = require('../utils/logger');
const { validateLocationPayload, getTripLiveLocation } = require('./location.service');
const { trackEvent } = require('./analytics.service');
const { getNearbyTravelTimesTable } = require('./routing.service');
const { createPlacesProvider } = require('./places/placesProvider.factory');
const { haversineKm } = require('./itineraryPostProcess');
const { getDestinationTimezone, getLocalClock } = require('../utils/destinationTimezone');
const { evaluatePlaceOpeningStatus } = require('../utils/openingHours');
const { hasPassForTrip } = require('./entitlement.service');
const { sanitizeErrorMessage } = require('../utils/redactCoordinates');

const VALID_CATEGORIES = new Set([
  'food',
  'atm',
  'fuel',
  'toilet',
  'pharmacy',
  'hospital',
  'activity',
  'spot',
]);

const VALID_ANCHORS = new Set([
  'current_location',
  'hotel',
  'next_stop',
  'named_place',
]);

// Bounded in-memory geocode cache strictly for city / landmark names (NEVER user coordinates)
const namedPlaceGeocodeCache = new Map();
const GEOCODE_CACHE_MAX = 300;

function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSimilarity(a, b) {
  const tokensA = new Set(normalizeText(a).split(' ').filter(Boolean));
  const tokensB = new Set(normalizeText(b).split(' ').filter(Boolean));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  return overlap / Math.min(tokensA.size, tokensB.size);
}

/**
 * Decide whether a conversational message needs a location-aware nearby search.
 * Handles English, Hindi (Devanagari), and Hinglish. Rejects non-location questions
 * like packing, weather, simple "what's next", or expense logging.
 */
function shouldHandleAsNearbySearch(message) {
  const text = String(message || '').trim();
  if (!text) return false;
  const lower = text.toLowerCase();

  // Exclude explicit non-nearby commands
  if (/^(note|memory|log|journal):/i.test(text)) return false;
  if (/\bwhat should i pack\b|\bpacking checklist\b|\bweather\b|\bbaarish\b|\btoday'?s (plan|schedule)\b/i.test(lower)) {
    return false;
  }
  // Expense logging pattern e.g. "lunch 450", "spent 300 on coffee"
  if (/\b(spent|paid|logged?|record)\b.*\d+/i.test(lower) || /^(lunch|dinner|breakfast|chai|cab|fuel|petrol|coffee)\s*(?:rs\.?|inr|₹)?\s*\d+/i.test(lower)) {
    return false;
  }

  const hasCategoryWord =
    /(\b(?:food|eat|eating|meal|dinner|lunch|breakfast|brunch|snacks?|cafes?|coffee|tea|chai|restaurants?|dhabas?|baker(?:y|ies)|biryani|momos?|street food)\b|\b(?:atms?|cash|banks?|paisa|paise)\b|\b(?:fuel|petrol|diesel|cng|gas stations?|petrol pumps?)\b|\b(?:toilets?|washrooms?|restrooms?|bathrooms?|loos?|shauchalaya)\b|\b(?:pharmac(?:y|ies)|chemists?|medical stores?|medicine|meds|dawai|dawa|davai)\b|\b(?:hospitals?|clinics?|doctors?|emergency|medical|aspatal|ilaj)\b|\b(?:places? to (?:eat|visit|see|go)|things to do|activities|sightseeing|spots?)\b|\b(?:khana|khane|khaana|khila|nashta|kuch khane|peene|jagah)\b|खाना|खाने|नाश्ता|चाय|एटीएम|पैसे|पेट्रोल|डीजल|टॉयलेट|वॉशरूम|दवाई|दवा|मेडिकल|अस्पताल|डॉक्टर|घूमने|जगह)/i.test(
      text
    );

  const hasLocationCue =
    /(\bnear(?:by)?\b|\baround\s+(?:me|here|hotel|stay|next stop)\b|\bclose(?:st)?\s+to\b|\bclosest\b|\bmy hotel\b|\bnext stop\b|\b(?:ke|k)\s*(?:paas|pass|aas\s*paas|aaspaas|nazdeek|nazdik|kareeb)\b|\b(?:paas|aaspaas|nazdeek)\s+(?:mein|me|koi)?\b|\b(?:in|at|around)\s+[a-zA-Z]{3,}|\b(?:koi\s+achhi|achha|badiya)\s+(?:jagah|restaurants?|cafes?|dhaba|hospital|hotel)\b|के\s*पास|पास\s*में|आस\s*पास|आसपास|नजदीक|नज़दीक|करीब|क़रीब|मेरे पास|यहाँ|यहा|यहीं\s*कहीं)/i.test(
      text
    );

  // Explicit place/service needs ("hospital near me", "Koi achhi jagah khane ke liye?", "place to eat", "nearest atm")
  const explicitNearbyPhrase =
    /\b(place to eat|where to eat|koi achhi jagah khane|khane ke liye|khane ki jagah|nearest|closest|where is (?:an?|the) (?:atm|hospital|pharmacy|chemist|toilet|washroom|petrol|fuel|restaurant))\b|कहाँ खा|खाने की जगह|खाने के लिए/i.test(
      text
    );

  return explicitNearbyPhrase || (hasCategoryWord && (hasLocationCue || /\b(?:near me|nearby)\b/i.test(text))) || (hasCategoryWord && /\?$/.test(text) && !/\b(?:make|generate|create|plan my)\b/i.test(lower));
}

/**
 * Fallback deterministic intent extractor for search_nearby when LLM tool-calling
 * is unavailable, mocked, or omitted optional parameters.
 */
function parseNearbyIntentDeterministic(message) {
  const text = String(message || '').trim();
  const lower = text.toLowerCase();

  let category = 'food';
  if (/(\bhospital\b|\bclinic\b|\bdoctor\b|\bemergency\b|\baspatal\b|\bilaj\b|अस्पताल|डॉक्टर)/i.test(text)) {
    category = 'hospital';
  } else if (/(\bpharmacy\b|\bchemist\b|\bmedical store\b|\bmedicine\b|\bdawai\b|\bdava\b|\bdavai\b|दवाई|दवा|मेडिकल)/i.test(text)) {
    category = 'pharmacy';
  } else if (/(\batm\b|\bcash\b|\bbank\b|\bpaisa\b|\bpaise\b|एटीएम|पैसे)/i.test(text)) {
    category = 'atm';
  } else if (/(\bfuel\b|\bpetrol\b|\bdiesel\b|\bcng\b|\bgas station\b|पेट्रोल|डीजल)/i.test(text)) {
    category = 'fuel';
  } else if (/(\btoilet\b|\bwashroom\b|\brestroom\b|\bbathroom\b|\bloo\b|\bshauchalaya\b|टॉयलेट|वॉशरूम|बाथरूम)/i.test(text)) {
    category = 'toilet';
  } else if (/(\bactivit|\btrek|\brafting|\bzipline|\bsafari|\badventure\b|\bkayaking|\bboating)/i.test(text)) {
    category = 'activity';
  } else if (/(\bspot|\bsightseeing|\bviewpoint|\bwaterfall|\bmuseum|\bfort|\btemple|\bmandir|\blake|\bcave|\bpark|\bthings to do|\bghoomne\b|घूमने)/i.test(text)) {
    category = 'spot';
  }

  let anchor = 'current_location';
  let place_name = null;

  if (/(\bhotel\b|\bhostel\b|\bstay\b|\broom\b|\bkamra\b|होटल)/i.test(lower)) {
    anchor = 'hotel';
  } else if (/(\bnext\s+stop\b|\bagl[ae]\s+stop\b|अगले\s*स्टॉप|अगला\s*स्टॉप)/i.test(text)) {
    anchor = 'next_stop';
  } else {
    // Check named location like "in Shillong", "near Police Bazar", "Jaipur mein"
    const namedPatterns = [
      /(?:\bin|\bat|\bnear|\baround)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,40}?)(?=\s+(?:open|now|under|below|ke|mein|me|for|\?|$)|[?!.,]|$)/i,
      /([A-Z][a-zA-Z\s'-]{2,30}?)\s+(?:mein|me|ke\s+paas|ke\s+pass|ke\s+aas\s*paas)\b/i,
    ];
    for (const pat of namedPatterns) {
      const m = text.match(pat);
      if (m && m[1]) {
        const candidate = m[1].trim();
        const candidateLower = candidate.toLowerCase();
        if (
          candidate.length >= 3 &&
          !/^(me|here|my|us|now|today|this|that|around|nearby|hotel|my hotel|next stop|my next stop|khana|khane|eat|food|jagah|place|some|good|best|a|an|the|koi)$/i.test(
            candidateLower
          ) &&
          !candidateLower.includes('next stop') &&
          !candidateLower.includes('my hotel')
        ) {
          anchor = 'named_place';
          place_name = candidate;
          break;
        }
      }
    }
  }

  let open_now = false;
  if (/(\bopen now\b|\bcurrently open\b|\bkhula\b|\babhi\b|अभी|खुला)/i.test(text)) {
    open_now = true;
  }

  let max_price = null;
  const priceMatch = text.match(/(?:under|below|less than|max|within|ke andar|se kam)\s*(?:rs\.?|inr|₹)?\s*(\d{2,5})/i);
  if (priceMatch) {
    max_price = Number.parseInt(priceMatch[1], 10);
  } else if (/(\bcheap\b|\bbudget\b|\bsasta\b|\bsaste\b|सस्ता)/i.test(text)) {
    max_price = 500;
  }

  let query = null;
  const cuisineKeywords = [
    'biryani', 'momos', 'momo', 'cafe', 'coffee', 'chai', 'tea', 'south indian',
    'north indian', 'veg', 'vegetarian', 'thali', 'dhaba', 'pizza', 'bakery', 'chinese', 'indian',
  ];
  for (const kw of cuisineKeywords) {
    if (lower.includes(kw)) {
      query = kw;
      break;
    }
  }

  return {
    category,
    query,
    anchor,
    place_name,
    open_now,
    max_price,
  };
}

function getTodayStartUtc() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

async function checkFreeNearbyQuota(userId, tripId = null) {
  if (!userId) return { allowed: true, isFreeTier: false, remaining: null };

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, plan: true },
  });
  if (!user) return { allowed: false, reason: 'USER_NOT_FOUND' };

  const isPro = user.plan === 'PRO';
  const hasPass = tripId ? await hasPassForTrip(userId, tripId) : false;
  if (isPro || hasPass) {
    return { allowed: true, isFreeTier: false, remaining: null };
  }

  const limit = VTM_LIVE_CONFIG.freeNearbySearchesPerDay;
  const used = await prisma.analyticsEvent.count({
    where: {
      userId,
      eventType: 'nearby_search_executed',
      createdAt: { gte: getTodayStartUtc() },
    },
  });

  if (used >= limit) {
    return {
      allowed: false,
      isFreeTier: true,
      limitReached: true,
      used,
      limit,
      remaining: 0,
    };
  }

  return {
    allowed: true,
    isFreeTier: true,
    limitReached: false,
    used,
    limit,
    remaining: Math.max(0, limit - used),
  };
}

async function getExternalCallsUsedToday() {
  return prisma.analyticsEvent.count({
    where: {
      eventType: 'external_places_api_call',
      createdAt: { gte: getTodayStartUtc() },
    },
  });
}

async function geocodePlaceName(placeQuery, { httpGet = axios.get, timeoutMs = VTM_LIVE_CONFIG.externalPlacesTimeoutMs } = {}) {
  const clean = String(placeQuery || '').trim();
  if (!clean) return null;

  // 1. Check Travenic destinations & spots first (no external HTTP call needed)
  const destMatch = await prisma.destination.findFirst({
    where: { name: { contains: clean, mode: 'insensitive' } },
    select: {
      id: true,
      name: true,
      state: { select: { name: true } },
      travelSpots: {
        select: { latitude: true, longitude: true },
        take: 25,
      },
    },
  });

  if (destMatch) {
    // Prefer Nominatim city center (cached) so outlier / 0,0 spots don't skew city coordinates,
    // while keeping destinationId & stateName so Travenic DB spots & Sponsored listings still match.
    const nominatimKey = normalizeText(`${destMatch.name} ${destMatch.state?.name || ''}`);
    let cityCenter = namedPlaceGeocodeCache.get(nominatimKey) || null;
    if (!cityCenter) {
      try {
        const nominatimBase = (process.env.NOMINATIM_URL || VTM_LIVE_CONFIG.nominatimUrl).replace(/\/+$/, '');
        const cityQuery = destMatch.state?.name ? `${destMatch.name}, ${destMatch.state.name}` : destMatch.name;
        const url = `${nominatimBase}/search?q=${encodeURIComponent(cityQuery)}&format=json&limit=1&addressdetails=1`;
        const { data } = await httpGet(url, {
          headers: { 'User-Agent': 'Travenic-VTM-Live/1.0 (https://travenic.in)' },
          timeout: timeoutMs,
        });
        const top = Array.isArray(data) ? data[0] : null;
        const nLat = top ? Number.parseFloat(top.lat) : NaN;
        const nLng = top ? Number.parseFloat(top.lon) : NaN;
        if (Number.isFinite(nLat) && Number.isFinite(nLng) && Math.abs(nLat) > 0.01) {
          cityCenter = {
            lat: nLat,
            lng: nLng,
            label: destMatch.name,
            destinationId: destMatch.id,
            destinationName: destMatch.name,
            stateName: destMatch.state?.name || null,
            country: top.address?.country || null,
            source: 'travenic_destination',
          };
          if (namedPlaceGeocodeCache.size >= GEOCODE_CACHE_MAX) namedPlaceGeocodeCache.clear();
          namedPlaceGeocodeCache.set(nominatimKey, cityCenter);
        }
      } catch (err) {
        logger.warn(`City-center Nominatim lookup skipped for "${destMatch.name}": ${sanitizeErrorMessage(err)}`);
      }
    }
    if (cityCenter) return cityCenter;

    // Median fallback across valid non-zero destination coordinates (resistant to outliers & 0,0)
    const valid = destMatch.travelSpots.filter(
      (s) =>
        typeof s.latitude === 'number' &&
        typeof s.longitude === 'number' &&
        (Math.abs(s.latitude) > 0.01 || Math.abs(s.longitude) > 0.01)
    );
    if (valid.length > 0) {
      const sortedLats = valid.map((s) => s.latitude).sort((a, b) => a - b);
      const sortedLngs = valid.map((s) => s.longitude).sort((a, b) => a - b);
      const mid = Math.floor(valid.length / 2);
      return {
        lat: sortedLats[mid],
        lng: sortedLngs[mid],
        label: destMatch.name,
        destinationId: destMatch.id,
        destinationName: destMatch.name,
        stateName: destMatch.state?.name || null,
        source: 'travenic_destination',
      };
    }
  }

  const spotMatch = await prisma.travelSpot.findFirst({
    where: {
      name: { contains: clean, mode: 'insensitive' },
      NOT: { AND: [{ latitude: 0 }, { longitude: 0 }] },
    },
    select: {
      id: true,
      name: true,
      latitude: true,
      longitude: true,
      destinationId: true,
      destination: { select: { name: true, state: { select: { name: true } } } },
    },
  });
  if (
    spotMatch &&
    typeof spotMatch.latitude === 'number' &&
    typeof spotMatch.longitude === 'number' &&
    (Math.abs(spotMatch.latitude) > 0.01 || Math.abs(spotMatch.longitude) > 0.01)
  ) {
    return {
      lat: spotMatch.latitude,
      lng: spotMatch.longitude,
      label: spotMatch.name,
      destinationId: spotMatch.destinationId,
      destinationName: spotMatch.destination?.name || null,
      stateName: spotMatch.destination?.state?.name || null,
      source: 'travenic_spot',
    };
  }

  // 2. Cached place-name lookup (never caches user live GPS)
  const cacheKey = normalizeText(clean);
  if (namedPlaceGeocodeCache.has(cacheKey)) {
    return namedPlaceGeocodeCache.get(cacheKey);
  }

  // 3. Nominatim geocode for landmark / locality name
  try {
    const nominatimBase = (process.env.NOMINATIM_URL || VTM_LIVE_CONFIG.nominatimUrl).replace(/\/+$/, '');
    const url = `${nominatimBase}/search?q=${encodeURIComponent(clean)}&format=json&limit=1&addressdetails=1`;
    const { data } = await httpGet(url, {
      headers: { 'User-Agent': 'Travenic-VTM-Live/1.0 (https://travenic.in)' },
      timeout: timeoutMs,
    });
    const top = Array.isArray(data) ? data[0] : null;
    if (top && top.lat && top.lon) {
      const lat = Number.parseFloat(top.lat);
      const lng = Number.parseFloat(top.lon);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        const result = {
          lat,
          lng,
          label: clean,
          country: top.address?.country || null,
          stateName: top.address?.state || null,
          destinationName: top.address?.city || top.address?.town || top.address?.village || clean,
          source: 'nominatim',
        };
        if (namedPlaceGeocodeCache.size >= GEOCODE_CACHE_MAX) namedPlaceGeocodeCache.clear();
        namedPlaceGeocodeCache.set(cacheKey, result);
        return result;
      }
    }
  } catch (err) {
    logger.warn(`Named-place geocode failed for "${clean}": ${sanitizeErrorMessage(err)}`);
  }

  return null;
}

/**
 * Resolve search anchor (current_location | hotel | next_stop | named_place) to coords.
 * Never accepts raw coordinates from the AI tool arguments.
 */
async function resolveSearchAnchor({
  anchor = 'current_location',
  placeName = null,
  userId = null,
  ctx = null,
  incomingLocation = null,
  fallbackStopId = null,
  fallbackAreaName = null,
  clientPlatform = null,
  geocodeFn = geocodePlaceName,
} = {}) {
  const normalizedAnchor = VALID_ANCHORS.has(anchor) ? anchor : 'current_location';

  if (normalizedAnchor === 'named_place' && placeName) {
    const geo = await geocodeFn(placeName);
    if (!geo) {
      return {
        resolved: false,
        anchor: 'named_place',
        reason: 'place_not_found',
        errorMessage: `I couldn't find "${placeName}" on the map. Try a city or landmark name (e.g., Shillong, Police Bazar, Patna, or Jaipur).`,
      };
    }
    return {
      resolved: true,
      anchor: 'named_place',
      lat: geo.lat,
      lng: geo.lng,
      label: geo.label || placeName,
      destinationId: geo.destinationId || null,
      destinationName: geo.destinationName || placeName,
      stateName: geo.stateName || null,
      country: geo.country || null,
      minutesUntilNextStop: null, // Named place query might be in a different city
      nextStopTitle: null,
    };
  }

  // Compute remaining minutes before today's next stop (if any) in destination TZ
  const destinationName = ctx?.destinationName || null;
  const stateName = ctx?.trip?.state?.name || null;
  const firstSpotWithCoords = ctx?.blocks?.find((b) => b.spotId);
  let baseDestTz = getDestinationTimezone({ destinationName, stateName });
  let minutesUntilNextStop = null;
  let nextStopTitle = ctx?.nextBlock?.title || null;
  if (ctx?.nextBlock?.startTime) {
    const clock = getLocalClock(baseDestTz);
    const [nh, nm] = String(ctx.nextBlock.startTime).split(':').map((n) => Number.parseInt(n, 10));
    if (Number.isFinite(nh) && Number.isFinite(nm)) {
      minutesUntilNextStop = nh * 60 + nm - clock.minutesFromMidnight;
    }
  }

  if (normalizedAnchor === 'hotel') {
    if (!ctx?.trip?.id) {
      return {
        resolved: false,
        anchor: 'hotel',
        reason: 'no_hotel_booking',
        errorMessage: "You don't have an active trip with a hotel booking saved yet. Share your current location or name the hotel/area (e.g. 'near Taj Palace Jaipur').",
      };
    }

    const hotelBooking = await prisma.externalBooking.findFirst({
      where: {
        tripId: ctx.trip.id,
        type: { in: ['HOTEL', 'HOSTEL'] },
        status: { not: 'CANCELLED' },
      },
      orderBy: { createdAt: 'desc' },
    });

    const hotelQuery = hotelBooking?.title
      ? `${hotelBooking.title}${destinationName ? `, ${destinationName}` : ''}`
      : null;

    if (!hotelQuery) {
      return {
        resolved: false,
        anchor: 'hotel',
        reason: 'no_hotel_booking',
        errorMessage: "No hotel is saved in this trip's bookings yet. Tell me the hotel or area name, or use your current location!",
      };
    }

    const geo = await geocodeFn(hotelQuery) || (destinationName ? await geocodeFn(destinationName) : null);
    if (!geo) {
      return {
        resolved: false,
        anchor: 'hotel',
        reason: 'hotel_geocode_failed',
        errorMessage: `I found your hotel (${hotelBooking.title}), but couldn't pinpoint its coordinates. Tell me the nearby area or use your current location.`,
      };
    }

    return {
      resolved: true,
      anchor: 'hotel',
      lat: geo.lat,
      lng: geo.lng,
      label: hotelBooking.title,
      destinationId: ctx.destinationId || geo.destinationId || null,
      destinationName: destinationName || geo.destinationName,
      stateName: stateName || geo.stateName,
      country: geo.country || null,
      minutesUntilNextStop,
      nextStopTitle,
    };
  }

  if (normalizedAnchor === 'next_stop') {
    const nextBlock = ctx?.nextBlock || (ctx?.blocks?.find((b) => !b.visited && b.type !== 'TRAVEL') || null);
    if (!nextBlock) {
      return {
        resolved: false,
        anchor: 'next_stop',
        reason: 'no_next_stop',
        errorMessage: "There's no upcoming stop left on today's schedule. Try asking for places near your current location or naming an area!",
      };
    }

    if (nextBlock.spotId) {
      const spot = await prisma.travelSpot.findUnique({
        where: { id: nextBlock.spotId },
        select: { id: true, name: true, latitude: true, longitude: true, destinationId: true },
      });
      if (spot && typeof spot.latitude === 'number' && typeof spot.longitude === 'number') {
        return {
          resolved: true,
          anchor: 'next_stop',
          lat: spot.latitude,
          lng: spot.longitude,
          label: spot.name,
          destinationId: ctx.destinationId || spot.destinationId,
          destinationName,
          stateName,
          minutesUntilNextStop,
          nextStopTitle: spot.name,
        };
      }
    }

    const geo = await geocodeFn(`${nextBlock.title}${destinationName ? `, ${destinationName}` : ''}`);
    if (geo) {
      return {
        resolved: true,
        anchor: 'next_stop',
        lat: geo.lat,
        lng: geo.lng,
        label: nextBlock.title,
        destinationId: ctx.destinationId || geo.destinationId,
        destinationName: destinationName || geo.destinationName,
        stateName: stateName || geo.stateName,
        minutesUntilNextStop,
        nextStopTitle: nextBlock.title,
      };
    }

    return {
      resolved: false,
      anchor: 'next_stop',
      reason: 'next_stop_unlocated',
      errorMessage: `I couldn't locate "${nextBlock.title}" on the map. Try sharing your current location or naming a nearby area.`,
    };
  }

  // current_location
  if (fallbackStopId) {
    const spot = await prisma.travelSpot.findUnique({
      where: { id: String(fallbackStopId) },
      select: { id: true, name: true, latitude: true, longitude: true, destinationId: true },
    });
    if (spot && typeof spot.latitude === 'number' && typeof spot.longitude === 'number') {
      return {
        resolved: true,
        anchor: 'fallback_stop',
        lat: spot.latitude,
        lng: spot.longitude,
        label: spot.name,
        destinationId: ctx?.destinationId || spot.destinationId,
        destinationName,
        stateName,
        minutesUntilNextStop,
        nextStopTitle,
      };
    }
  }

  if (fallbackAreaName) {
    const areaQuery = destinationName && !fallbackAreaName.toLowerCase().includes(destinationName.toLowerCase())
      ? `${fallbackAreaName}, ${destinationName}`
      : fallbackAreaName;
    const geo = await geocodeFn(areaQuery) || await geocodeFn(fallbackAreaName);
    if (geo) {
      return {
        resolved: true,
        anchor: 'fallback_area',
        lat: geo.lat,
        lng: geo.lng,
        label: fallbackAreaName,
        destinationId: ctx?.destinationId || geo.destinationId,
        destinationName: destinationName || geo.destinationName,
        stateName: stateName || geo.stateName,
        country: geo.country || null,
        minutesUntilNextStop,
        nextStopTitle,
      };
    }
  }

  // Fresh validated location on current request
  if (incomingLocation) {
    const validation = validateLocationPayload(incomingLocation);
    if (!validation.valid) {
      return {
        resolved: false,
        anchor: 'current_location',
        reason: 'invalid_location',
        invalidStatus: 400,
        errorMessage: sanitizeErrorMessage(validation.error),
      };
    }
    if (validation.isStale) {
      return {
        resolved: false,
        anchor: 'current_location',
        reason: 'stale_location',
        needsLocationAction: true,
        errorMessage: `Your shared location is ${validation.ageMinutes} minutes old (stale after ${VTM_LIVE_CONFIG.locationStaleMinutes} minutes). Please tap "Use my location" to refresh, pick "I'm at...", or name an area.`,
      };
    }

    const tz = getDestinationTimezone({
      destinationName,
      stateName,
      lat: validation.coords.lat,
      lng: validation.coords.lng,
    });
    if (ctx?.nextBlock?.startTime && !firstSpotWithCoords) {
      const clock = getLocalClock(tz);
      const [nh, nm] = String(ctx.nextBlock.startTime).split(':').map((n) => Number.parseInt(n, 10));
      if (Number.isFinite(nh) && Number.isFinite(nm)) {
        minutesUntilNextStop = nh * 60 + nm - clock.minutesFromMidnight;
      }
    }

    return {
      resolved: true,
      anchor: 'current_location',
      lat: validation.coords.lat,
      lng: validation.coords.lng,
      label: 'your current location',
      destinationId: ctx?.destinationId || null,
      destinationName,
      stateName,
      timeZone: tz,
      minutesUntilNextStop,
      nextStopTitle,
    };
  }

  // Mobile-only stored TripLiveLocation fallback (strictly < 10 min enforced inside getTripLiveLocation)
  if (clientPlatform === 'mobile' && userId && ctx?.trip?.id) {
    const stored = await getTripLiveLocation(userId, ctx.trip.id);
    if (stored) {
      const tz = getDestinationTimezone({
        destinationName,
        stateName,
        lat: stored.lat,
        lng: stored.lng,
      });
      return {
        resolved: true,
        anchor: 'current_location',
        lat: stored.lat,
        lng: stored.lng,
        label: 'your current location',
        destinationId: ctx.destinationId || null,
        destinationName,
        stateName,
        timeZone: tz,
        minutesUntilNextStop,
        nextStopTitle,
      };
    }
  }

  return {
    resolved: false,
    anchor: 'current_location',
    reason: 'location_unavailable',
    needsLocationAction: true,
    errorMessage: "I don't have your current location yet. Tap 'Use my location', pick 'I'm at...' from today's stops, or include a city/area (like 'food in Shillong').",
  };
}

function parsePriceNumber(priceStr) {
  if (priceStr === null || priceStr === undefined) return null;
  if (typeof priceStr === 'number') return priceStr;
  const s = String(priceStr).trim();
  if (/free/i.test(s)) return 0;
  const numMatch = s.replace(/,/g, '').match(/(\d+)/);
  if (numMatch) return Number.parseInt(numMatch[1], 10);
  const dollarCount = (s.match(/\$/g) || []).length;
  if (dollarCount === 1) return 350;
  if (dollarCount === 2) return 900;
  if (dollarCount === 3) return 2200;
  if (dollarCount >= 4) return 4500;
  return null;
}

/**
 * Evaluate optional explicit user diet preference against place metadata.
 * NEVER infers user diet; shows "Not confirmed" when place diet info is unknown.
 */
function evaluateDietStatus(userDiet, place) {
  if (!userDiet) return { compatible: true, dietStatus: null };
  const target = String(userDiet).trim().toLowerCase();
  const tags = place.dietTags || {};
  const spotTags = Array.isArray(place.spotTags) ? place.spotTags.map((t) => String(t).toLowerCase()) : [];

  if (target === 'veg' || target === 'vegetarian') {
    const val = tags['diet:vegetarian'];
    if (val === 'no') return { compatible: false, dietStatus: 'Not vegetarian' };
    if (val === 'yes' || val === 'only' || spotTags.includes('veg') || spotTags.includes('vegetarian')) {
      return { compatible: true, dietStatus: 'Vegetarian confirmed' };
    }
    return { compatible: true, dietStatus: 'Not confirmed' };
  }

  if (target === 'vegan') {
    const val = tags['diet:vegan'];
    if (val === 'no') return { compatible: false, dietStatus: 'Not vegan' };
    if (val === 'yes' || val === 'only' || spotTags.includes('vegan')) {
      return { compatible: true, dietStatus: 'Vegan confirmed' };
    }
    return { compatible: true, dietStatus: 'Not confirmed' };
  }

  if (target === 'halal') {
    const val = tags['diet:halal'];
    if (val === 'no') return { compatible: false, dietStatus: 'Not halal' };
    if (val === 'yes' || val === 'only' || spotTags.includes('halal')) {
      return { compatible: true, dietStatus: 'Halal confirmed' };
    }
    return { compatible: true, dietStatus: 'Not confirmed' };
  }

  if (target === 'jain') {
    const val = tags['diet:jain'];
    if (val === 'no') return { compatible: false, dietStatus: 'Not Jain' };
    if (val === 'yes' || val === 'only' || spotTags.includes('jain')) {
      return { compatible: true, dietStatus: 'Jain confirmed' };
    }
    return { compatible: true, dietStatus: 'Not confirmed' };
  }

  return { compatible: true, dietStatus: 'Not confirmed' };
}

/**
 * Search Travenic DB (TravelSpot, Activity, ExclusiveListing) near anchor coords.
 */
async function searchTravenicDatabase({ category, query, lat, lng, radiusKm, destinationId = null }) {
  const candidates = [];
  const latDelta = radiusKm / 111.0;
  const lngDelta = radiusKm / (111.0 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));

  // 1. TravelSpot (spots, activities, food markets/hubs)
  if (['spot', 'activity', 'food'].includes(category)) {
    const spotTypesMap = {
      spot: ['waterfall', 'viewpoint', 'cave', 'market', 'lake', 'village', 'museum', 'trek', 'temple', 'park'],
      activity: ['trek', 'waterfall', 'lake', 'cave', 'park', 'market'],
      food: ['market'],
    };

    const spots = await prisma.travelSpot.findMany({
      where: {
        latitude: { gte: lat - latDelta, lte: lat + latDelta },
        longitude: { gte: lng - lngDelta, lte: lng + lngDelta },
        type: { in: spotTypesMap[category] },
      },
      select: {
        id: true,
        name: true,
        type: true,
        latitude: true,
        longitude: true,
        openingTime: true,
        closingTime: true,
        closedDays: true,
        entryFee: true,
        reviewScore: true,
        aiSummary: true,
        tags: true,
        destinationId: true,
        activities: category === 'activity'
          ? { where: { isBookable: true }, select: { id: true, name: true, price: true, durationMinutes: true }, take: 3 }
          : false,
      },
      take: 40,
    });

    for (const s of spots) {
      if (Math.abs(s.latitude) < 0.01 && Math.abs(s.longitude) < 0.01) continue;
      const distKm = haversineKm(lat, lng, s.latitude, s.longitude);
      if (distKm > radiusKm) continue;

      const tagsArr = Array.isArray(s.tags) ? s.tags.map((t) => String(t).toLowerCase()) : [];
      if (category === 'food') {
        const textBlob = `${s.name} ${s.aiSummary || ''} ${tagsArr.join(' ')}`.toLowerCase();
        const isFoodSpot = /(food|cafe|eat|market|street|restaurant|dhaba|chai|tea|bazar|bazaar|cuisine)/.test(textBlob);
        if (!isFoodSpot) continue;
      }

      if (category === 'activity' && Array.isArray(s.activities) && s.activities.length > 0) {
        for (const act of s.activities) {
          if (query && !normalizeText(`${act.name} ${s.name}`).includes(normalizeText(query))) continue;
          candidates.push({
            id: `act:${act.id}`,
            source: 'travenic_activity',
            sourceId: act.id,
            spotId: s.id,
            name: `${act.name} (${s.name})`,
            typeLabel: 'Bookable Activity',
            category,
            lat: s.latitude,
            lng: s.longitude,
            openingTime: s.openingTime,
            closingTime: s.closingTime,
            closedDays: s.closedDays,
            price: act.price ? `₹${Math.round(act.price)}` : 'Free',
            rating: s.reviewScore || 4.5,
            spotTags: tagsArr,
            isSponsored: false,
            canBook: true,
            distanceKmRaw: distKm,
          });
        }
      }

      const spotQueryMatch = query
        ? normalizeText(`${s.name} ${s.type} ${tagsArr.join(' ')}`).includes(normalizeText(query))
        : true;
      if (query && category !== 'food' && !spotQueryMatch) {
        continue;
      }

      candidates.push({
        id: `spot:${s.id}`,
        source: 'travenic_db',
        sourceId: s.id,
        spotId: s.id,
        name: s.name,
        typeLabel: String(s.type).charAt(0).toUpperCase() + String(s.type).slice(1),
        category,
        lat: s.latitude,
        lng: s.longitude,
        openingTime: s.openingTime,
        closingTime: s.closingTime,
        closedDays: s.closedDays,
        price: s.entryFee > 0 ? `₹${s.entryFee}` : 'Free',
        rating: s.reviewScore || 4.5,
        spotTags: tagsArr,
        isSponsored: false,
        canBook: false,
        distanceKmRaw: distKm,
      });
    }
  }

  // 2. ExclusiveListing (Paid Partner / Sponsored listings by destination)
  const exclusiveCategoryMap = {
    food: ['FOOD'],
    activity: ['EXPERIENCE', 'SHOPPING'],
    spot: ['EXPERIENCE', 'SHOPPING'],
  };
  const exCats = exclusiveCategoryMap[category];
  if (exCats && destinationId) {
    const exclusives = await prisma.exclusiveListing.findMany({
      where: {
        isActive: true,
        destinationId,
        category: { in: exCats },
      },
      orderBy: { displayOrder: 'asc' },
      take: 5,
    });
    for (const ex of exclusives) {
      if (query && !normalizeText(`${ex.name} ${ex.shortDescription}`).includes(normalizeText(query))) {
        continue;
      }
      candidates.push({
        id: `exclusive:${ex.id}`,
        source: 'travenic_sponsored',
        sourceId: ex.id,
        name: ex.name,
        typeLabel: `Travenic Partner · ${ex.category}`,
        category,
        lat: null, // ExclusiveListing schema has destinationId & address rather than coordinates
        lng: null,
        address: ex.address || null,
        openingHours: null,
        price: ex.price || null,
        rating: ex.rating || 4.6,
        phone: ex.phone || null,
        website: ex.bookingUrl || ex.website || null,
        isSponsored: true,
        badge: 'Sponsored',
        distanceKmRaw: null,
      });
    }
  }

  return candidates;
}

function deduplicatePlaces(places) {
  const deduped = [];
  for (const place of places) {
    let merged = false;
    for (const existing of deduped) {
      const sameExternalId = place.sourceId && existing.sourceId && place.source === existing.source && place.sourceId === existing.sourceId;
      const sim = tokenSimilarity(place.name, existing.name);
      const closeEnough =
        typeof place.lat === 'number' &&
        typeof existing.lat === 'number' &&
        haversineKm(place.lat, place.lng, existing.lat, existing.lng) <= 0.15;

      if (sameExternalId || (sim >= 0.7 && (closeEnough || place.lat == null || existing.lat == null))) {
        // Keep DB / sponsored entry as primary and enrich missing metadata
        if (existing.isSponsored === false && place.isSponsored === true) {
          existing.isSponsored = true;
          existing.badge = 'Sponsored';
        }
        existing.openingHours = existing.openingHours || place.openingHours || null;
        existing.phone = existing.phone || place.phone || null;
        existing.address = existing.address || place.address || null;
        existing.price = existing.price || place.price || null;
        if (existing.lat == null && typeof place.lat === 'number') {
          existing.lat = place.lat;
          existing.lng = place.lng;
        }
        merged = true;
        break;
      }
    }
    if (!merged) deduped.push({ ...place });
  }
  return deduped;
}

function buildDirectionsUrl(place) {
  if (typeof place.lat === 'number' && typeof place.lng === 'number') {
    return `https://www.openstreetmap.org/directions?to=${place.lat},${place.lng}`;
  }
  return `https://www.openstreetmap.org/search?query=${encodeURIComponent(place.name)}`;
}

function buildCardReason({ travelTimeText, openEval, minutesUntilNextStop, nextStopTitle, isSponsored, dietStatus, isHealthcare }) {
  const parts = [];
  if (travelTimeText) parts.push(travelTimeText);
  if (openEval?.status === 'OPEN') parts.push('Open now');
  else if (openEval?.status === 'UNKNOWN') parts.push('Hours not confirmed');

  if (!isHealthcare && typeof minutesUntilNextStop === 'number' && minutesUntilNextStop > 0 && nextStopTitle) {
    parts.push(`Fits your ~${minutesUntilNextStop} min gap before ${nextStopTitle}`);
  }
  if (isSponsored) parts.push('Featured partner');
  if (dietStatus && dietStatus !== 'Not confirmed') parts.push(dietStatus);
  return parts.join(' · ') || 'Nearby match';
}

/**
 * Main shared search_nearby execution used by BOTH VTM and Kora tools,
 * and by /vtm/nearby/search ("Show more").
 */
async function executeNearbySearch({
  category = 'spot',
  query = null,
  anchor = 'current_location',
  place_name = null,
  open_now = false,
  max_price = null,
  offset = 0,
  userId = null,
  ctx = null,
  incomingLocation = null,
  fallbackStopId = null,
  fallbackAreaName = null,
  clientPlatform = null,
  chatSource = 'vtm',
  now = new Date(),
  // Optional overrides for clean deterministic unit testing
  placesProvider = null,
  routingTableFn = getNearbyTravelTimesTable,
  geocodeFn = geocodePlaceName,
  skipQuotaCheck = false,
} = {}) {
  const cleanCategory = VALID_CATEGORIES.has(String(category || '').toLowerCase())
    ? String(category).toLowerCase()
    : 'spot';
  const cleanAnchor = VALID_ANCHORS.has(String(anchor || '').toLowerCase())
    ? String(anchor).toLowerCase()
    : 'current_location';
  const isHealthcare = cleanCategory === 'hospital' || cleanCategory === 'pharmacy';

  // 1. Free daily nearby search limit check (skip for "Show more" paging offset > 0 or PRO/TripPass)
  if (!skipQuotaCheck && offset === 0 && userId) {
    const quota = await checkFreeNearbyQuota(userId, ctx?.trip?.id || null);
    if (!quota.allowed) {
      return {
        ok: true,
        limitReached: true,
        noResults: false,
        category: cleanCategory,
        anchor: cleanAnchor,
        cards: [],
        totalAvailable: 0,
        hasMore: false,
        answer: `You have reached today's free limit of ${quota.limit} nearby searches. Upgrade with a Whole Trip Pass (₹499) for unlimited live nearby searches and trip assistance!`,
      };
    }
  }

  // 2. Resolve anchor -> coordinates
  const resolvedAnchor = await resolveSearchAnchor({
    anchor: cleanAnchor,
    placeName: place_name,
    userId,
    ctx,
    incomingLocation,
    fallbackStopId,
    fallbackAreaName,
    clientPlatform,
    geocodeFn,
  });

  if (!resolvedAnchor.resolved) {
    return {
      ok: resolvedAnchor.invalidStatus ? false : true,
      status: resolvedAnchor.invalidStatus || 200,
      locationStatus: resolvedAnchor.reason,
      needsLocationAction: Boolean(resolvedAnchor.needsLocationAction),
      category: cleanCategory,
      anchor: cleanAnchor,
      cards: [],
      totalAvailable: 0,
      hasMore: false,
      noResults: false,
      answer: resolvedAnchor.errorMessage,
    };
  }

  const destinationTimeZone = resolvedAnchor.timeZone || getDestinationTimezone({
    destinationName: resolvedAnchor.destinationName,
    stateName: resolvedAnchor.stateName,
    country: resolvedAnchor.country,
    lat: resolvedAnchor.lat,
    lng: resolvedAnchor.lng,
  });

  // 3. Load explicit optional user diet preference ONLY (never inferred!)
  let explicitUserDiet = null;
  if (!isHealthcare && userId) {
    const userRow = await prisma.user.findUnique({
      where: { id: userId },
      select: { dna: true },
    });
    explicitUserDiet = userRow?.dna?.preferences?.diet || userRow?.dna?.diet || null;
  }

  // 4. Search DB + external provider across radius steps [2, 5, 15] km
  const radiusSteps = VTM_LIVE_CONFIG.searchRadiusStepsKm || [2, 5, 15];
  const provider = placesProvider || createPlacesProvider();
  const limitPerPage = VTM_LIVE_CONFIG.resultsPerAnswer || 3;
  const maxPriceNum = typeof max_price === 'number' && Number.isFinite(max_price) ? max_price : null;

  let externalCapReached = false;
  let providerFailed = false;
  let searchedRadiusKm = radiusSteps[0];
  let widenedFromKm = null;
  let survivingCandidates = [];

  for (let i = 0; i < radiusSteps.length; i++) {
    const radiusKm = radiusSteps[i];
    searchedRadiusKm = radiusKm;

    const dbPlaces = await searchTravenicDatabase({
      category: cleanCategory,
      query,
      lat: resolvedAnchor.lat,
      lng: resolvedAnchor.lng,
      radiusKm,
      destinationId: resolvedAnchor.destinationId || null,
    });

    let externalPlaces = [];
    let shouldCallExternal = dbPlaces.filter((p) => typeof p.lat === 'number').length < limitPerPage;
    if (['food', 'atm', 'fuel', 'toilet', 'pharmacy', 'hospital'].includes(cleanCategory)) {
      shouldCallExternal = true;
    }

    if (shouldCallExternal) {
      const usedToday = await getExternalCallsUsedToday();
      if (usedToday >= VTM_LIVE_CONFIG.externalPlacesDailyLimit) {
        externalCapReached = true;
      } else {
        await trackEvent({
          userId: userId || null,
          tripId: ctx?.trip?.id || null,
          eventType: 'external_places_api_call',
          metadata: { provider: provider.name, category: cleanCategory, radiusKm },
        });
        try {
          const extRes = await provider.searchNearby({
            category: cleanCategory,
            query,
            lat: resolvedAnchor.lat,
            lng: resolvedAnchor.lng,
            radiusMeters: radiusKm * 1000,
            limit: 20,
          });
          externalPlaces = (Array.isArray(extRes?.places) ? extRes.places : []).map((ext, idx) => ({
            ...ext,
            id: ext.id || ext.externalId || `ext:${cleanCategory}:${radiusKm}:${idx}`,
          }));
        } catch (err) {
          providerFailed = true;
          logger.warn(`Places provider error: ${sanitizeErrorMessage(err)}`);
        }
      }
    }

    const merged = deduplicatePlaces([...dbPlaces, ...externalPlaces]);

    // Filter merged results according to spec rules
    const filtered = [];
    for (const item of merged) {
      const openEval = evaluatePlaceOpeningStatus({
        openingHours: item.openingHours || null,
        openingTime: item.openingTime || null,
        closingTime: item.closingTime || null,
        closedDays: item.closedDays || null,
        timeZone: destinationTimeZone,
        now,
      });

      if (!isHealthcare) {
        if (open_now && openEval.status === 'CLOSED') {
          continue;
        }
        const dietCheck = evaluateDietStatus(explicitUserDiet, item);
        if (!dietCheck.compatible) continue;
        item.dietStatus = dietCheck.dietStatus;

        if (maxPriceNum !== null) {
          const pNum = parsePriceNumber(item.price);
          if (pNum !== null && pNum > maxPriceNum) continue;
        }
      } else {
        item.dietStatus = null;
      }

      item.openEval = openEval;
      filtered.push(item);
    }

    // If open_now excluded everything, allow UNKNOWN ("Call to confirm") rather than missing urgent places
    if (filtered.length > 0) {
      survivingCandidates = filtered;
      if (i > 0) widenedFromKm = radiusSteps[0];
      break;
    }

    // Do not keep wasting external quota on wider rings if cap hit or provider down on step 0 unless DB has items
    if (providerFailed && dbPlaces.length === 0 && i === 0) {
      // Try one more only if not network failure, or stop cleanly when external provider failed
      break;
    }
  }

  // 5. Compute travel times using ONE uncached OSRM Table request
  const coordCandidates = survivingCandidates
    .map((c, idx) => ({
      cand: c,
      key: c.id || c.externalId || `cand:${idx}`,
    }))
    .filter(({ cand }) => typeof cand.lat === 'number' && typeof cand.lng === 'number')
    .map(({ cand, key }) => {
      cand.id = key;
      return { key, lat: cand.lat, lng: cand.lng };
    });

  const tableOut = await routingTableFn(
    { lat: resolvedAnchor.lat, lng: resolvedAnchor.lng },
    coordCandidates
  );

  const enriched = survivingCandidates.map((c) => {
    const rt = tableOut.results?.get(c.id);
    const travelTimeMinutes = rt ? rt.travelTimeMinutes : null;
    const distanceKm = rt
      ? rt.distanceKm
      : typeof c.lat === 'number' && typeof c.lng === 'number'
        ? Math.round(haversineKm(resolvedAnchor.lat, resolvedAnchor.lng, c.lat, c.lng) * 10) / 10
        : null;
    const travelMode = rt?.travelMode || (distanceKm != null ? 'estimated_drive' : null);

    let travelTimeText = 'Near city center';
    if (travelTimeMinutes != null && distanceKm != null) {
      travelTimeText = travelMode === 'estimated_drive'
        ? `~${travelTimeMinutes} min drive (est.) · ${distanceKm} km`
        : `${travelTimeMinutes} min drive · ${distanceKm} km`;
    } else if (c.address) {
      travelTimeText = c.address;
    }

    // Ranking score
    let score = 0;
    if (isHealthcare) {
      score = -(travelTimeMinutes ?? (distanceKm != null ? distanceKm * 3 : 999));
    } else {
      const openWeight = c.openEval.status === 'OPEN' ? 100 : c.openEval.status === 'UNKNOWN' ? 40 : -100;
      const sponsoredWeight = c.isSponsored ? 25 : 0;
      const ratingWeight = (c.rating || 4.2) * 5;
      const timePenalty = (travelTimeMinutes ?? 10) * 1.8;
      let fitWeight = 0;
      if (typeof resolvedAnchor.minutesUntilNextStop === 'number' && travelTimeMinutes != null) {
        if (travelTimeMinutes * 2 + 30 <= resolvedAnchor.minutesUntilNextStop) {
          fitWeight = 20;
        }
      }
      score = openWeight + sponsoredWeight + ratingWeight + fitWeight - timePenalty;
    }

    return {
      id: c.id,
      source: c.source,
      sourceId: c.sourceId,
      spotId: c.spotId || null,
      name: c.name,
      type: c.typeLabel,
      category: cleanCategory,
      price: c.price || 'Price not listed',
      travelTimeMinutes,
      distanceKm,
      travelMode,
      travelTimeText,
      openStatus: c.openEval.status,
      openStatusText: c.openEval.label,
      dietStatus: c.dietStatus || null,
      isSponsored: Boolean(c.isSponsored),
      badge: c.badge || null,
      address: c.address || null,
      phone: c.phone || null,
      website: c.website || null,
      directionsUrl: buildDirectionsUrl(c),
      lat: typeof c.lat === 'number' ? c.lat : null,
      lng: typeof c.lng === 'number' ? c.lng : null,
      reason: buildCardReason({
        travelTimeText,
        openEval: c.openEval,
        minutesUntilNextStop: resolvedAnchor.minutesUntilNextStop,
        nextStopTitle: resolvedAnchor.nextStopTitle,
        isSponsored: c.isSponsored,
        dietStatus: c.dietStatus,
        isHealthcare,
      }),
      canAddToPlan: true,
      needsConfirmation: true,
      _score: score,
    };
  });

  enriched.sort((a, b) => {
    if (isHealthcare) {
      return (a.travelTimeMinutes ?? 9999) - (b.travelTimeMinutes ?? 9999);
    }
    return b._score - a._score;
  });

  const cleanAll = enriched.map(({ _score, ...card }) => card);
  const startIdx = Math.max(0, Number.parseInt(offset, 10) || 0);
  const pagedCards = cleanAll.slice(startIdx, startIdx + limitPerPage);
  const hasMore = startIdx + pagedCards.length < cleanAll.length;
  const noResults = pagedCards.length === 0;

  // 6. Track coordinate-free analytics
  if (offset === 0 && userId) {
    await trackEvent({
      userId,
      tripId: ctx?.trip?.id || null,
      eventType: 'nearby_search_executed',
      metadata: {
        category: cleanCategory,
        anchor: resolvedAnchor.anchor,
        chatSource,
        resultCount: pagedCards.length,
        searchedRadiusKm,
        widened: Boolean(widenedFromKm),
        externalCapReached,
        providerFailed,
      },
    });
    if (noResults) {
      await trackEvent({
        userId,
        tripId: ctx?.trip?.id || null,
        eventType: 'nearby_search_no_results',
        metadata: { category: cleanCategory, anchor: resolvedAnchor.anchor, searchedRadiusKm },
      });
    }
  }

  // 7. Build deterministic summary fallback for offline / AI failure / direct rendering
  const notices = [];
  if (externalCapReached) {
    notices.push('Daily external places cap reached — showing Travenic database results only, so results may be limited.');
  }
  if (providerFailed && pagedCards.length === 0) {
    notices.push('External places lookup is temporarily unavailable and nothing matched in our database nearby.');
  } else if (providerFailed) {
    notices.push('External places service was unavailable, showing verified Travenic database results.');
  }
  if (widenedFromKm) {
    notices.push(`Nothing matched within ${widenedFromKm} km, so I widened the search to ${searchedRadiusKm} km.`);
  }

  let fallbackSummary;
  if (noResults) {
    fallbackSummary =
      notices.length > 0
        ? notices.join(' ')
        : `No ${cleanCategory} places were found within ${searchedRadiusKm} km of ${resolvedAnchor.label}. Try another area or broader category.`;
  } else {
    const gapNote =
      !isHealthcare && typeof resolvedAnchor.minutesUntilNextStop === 'number' && resolvedAnchor.minutesUntilNextStop > 0 && resolvedAnchor.nextStopTitle
        ? ` You have about ${resolvedAnchor.minutesUntilNextStop} minutes before ${resolvedAnchor.nextStopTitle}.`
        : '';
    fallbackSummary = `${notices.length ? `${notices.join(' ')} ` : ''}Found ${pagedCards.length} ${cleanCategory} option(s) near ${resolvedAnchor.label}:${gapNote}`;
  }

  return {
    ok: true,
    category: cleanCategory,
    anchor: resolvedAnchor.anchor,
    anchorLabel: resolvedAnchor.label,
    destinationTimeZone,
    searchedRadiusKm,
    widenedFromKm,
    externalCapReached,
    providerFailed,
    osrmUsed: Boolean(tableOut.osrmUsed),
    noResults,
    cards: pagedCards,
    offset: startIdx,
    totalAvailable: cleanAll.length,
    hasMore,
    searchParams: {
      category: cleanCategory,
      query,
      anchor: cleanAnchor,
      place_name,
      open_now,
      max_price,
    },
    minutesUntilNextStop: resolvedAnchor.minutesUntilNextStop,
    nextStopTitle: resolvedAnchor.nextStopTitle,
    attribution: VTM_LIVE_CONFIG.osmAttribution,
    answer: fallbackSummary,
  };
}

/**
 * Strip coordinates & internal fields before passing search_nearby output to Groq.
 * Groq sees only names, types, prices, travel times, open statuses, diet statuses, and reasons.
 */
function sanitizeSearchResultForLlm(searchResult) {
  if (!searchResult) return null;
  return {
    category: searchResult.category,
    anchorLabel: searchResult.anchorLabel,
    searchedRadiusKm: searchResult.searchedRadiusKm,
    widenedFromKm: searchResult.widenedFromKm,
    externalCapReached: searchResult.externalCapReached,
    providerFailed: searchResult.providerFailed,
    noResults: searchResult.noResults,
    limitReached: Boolean(searchResult.limitReached),
    locationStatus: searchResult.locationStatus || null,
    minutesUntilNextStop: searchResult.minutesUntilNextStop ?? null,
    nextStopTitle: searchResult.nextStopTitle ?? null,
    places: (searchResult.cards || []).map((c, idx) => ({
      rank: idx + 1,
      name: c.name,
      type: c.type,
      price: c.price,
      travelTime: c.travelTimeText,
      openStatus: c.openStatusText,
      dietStatus: c.dietStatus,
      sponsored: c.isSponsored ? 'Sponsored' : null,
      reason: c.reason,
    })),
    note:
      searchResult.noResults
        ? searchResult.answer
        : 'Only mention the places listed above. Never invent any place, price, travel time, opening hours, or coordinate. Reply in the user language (Hindi, English, or Hinglish).',
  };
}

/**
 * Shared AI-backed + deterministic-fallback nearby chat pipeline used by BOTH VTM and Kora.
 * - Tries Groq tool-calling with `search_nearby` (so AI understands Hindi/English/Hinglish and words the reply)
 * - Falls back cleanly to deterministic parser + executeNearbySearch when Groq fails or skips tool
 */
async function runSharedNearbyChat({
  message,
  history = [],
  userId = null,
  tripId = null,
  ctx = null,
  incomingLocation = null,
  fallbackStopId = null,
  fallbackAreaName = null,
  clientPlatform = null,
  chatSource = 'vtm',
  placesProvider = null,
  routingTableFn = getNearbyTravelTimesTable,
  geocodeFn = geocodePlaceName,
  groqChatFn = null,
  useAiToolCalling = true,
} = {}) {
  const cleanMsg = String(message || '').trim();
  const quota = userId ? await checkFreeNearbyQuota(userId, tripId || ctx?.trip?.id || null) : { allowed: true };
  if (!quota.allowed) {
    return {
      answer: `You have used today's ${quota.limit} free nearby searches. Upgrade with a Whole Trip Pass (₹499) for unlimited live searches and full travel assistance!`,
      source: `${chatSource}_nearby_limit`,
      limitReached: true,
      cards: [],
      searchMeta: {
        limitReached: true,
        used: quota.used,
        limit: quota.limit,
      },
    };
  }

  const nearbyContext = {
    ctx,
    incomingLocation,
    fallbackStopId,
    fallbackAreaName,
    clientPlatform,
    chatSource,
    placesProvider,
    routingTableFn,
    geocodeFn,
    skipQuotaCheck: true, // already checked above cleanly
  };

  let aiAnswer = null;
  let searchRes = null;

  if (useAiToolCalling && (groqChatFn || process.env.GROQ_API_KEY)) {
    try {
      const { callGroqChatWithTools, SEARCH_NEARBY_TOOL } = require('./ai.service');
      const runner = groqChatFn || callGroqChatWithTools;

      const nearbySystemPrompt = `You are Travenic's helpful location-aware travel assistant (${chatSource === 'kora' ? 'Kora' : 'Travel Manager'}).
You MUST call the \`search_nearby\` tool to answer the user's request for places or services.
RULES:
- NEVER supply coordinates; only pass category, query, anchor (current_location | hotel | next_stop | named_place), place_name, open_now, max_price.
- If the user says "in Shillong" / "Jaipur mein" / "near Police Bazar", set anchor="named_place" and place_name="<place>".
- After receiving tool results, ONLY mention places returned by the tool. Never invent a place, price, time, or coordinate.
- If hours say "Call to confirm", mention calling to confirm. If a listing is "Sponsored", mention it cleanly.
- If no results were found or location is missing/stale or limit reached, explain clearly in the user's language (Hindi, English, or Hinglish).
- Reply briefly (2-4 sentences) in the SAME language the user wrote in (Hindi, English, or Hinglish). Do NOT use markdown tables.`;

      const msgs = [
        { role: 'system', content: nearbySystemPrompt },
        ...(Array.isArray(history) ? history.slice(-4) : []).map((h) => ({
          role: h.role === 'user' || h.sender === 'user' ? 'user' : 'assistant',
          content: String(h.content || h.text || ''),
        })),
        { role: 'user', content: cleanMsg },
      ];

      const aiRes = await runner(msgs, {
        prisma,
        userId,
        tripId: tripId || ctx?.trip?.id || null,
        tools: [SEARCH_NEARBY_TOOL],
        nearbyContext,
      });

      if (aiRes?.nearbyResult) {
        searchRes = aiRes.nearbyResult;
        aiAnswer = aiRes.answer;
      }
    } catch (err) {
      logger.warn(`[${chatSource}] Nearby AI tool-calling fallback: ${sanitizeErrorMessage(err)}`);
    }
  }

  if (!searchRes) {
    const intent = parseNearbyIntentDeterministic(cleanMsg);
    searchRes = await executeNearbySearch({
      ...intent,
      userId,
      ctx,
      incomingLocation,
      fallbackStopId,
      fallbackAreaName,
      clientPlatform,
      chatSource,
      placesProvider,
      routingTableFn,
      geocodeFn,
      skipQuotaCheck: true,
    });
  }

  if (!searchRes.ok && searchRes.status === 400) {
    return {
      ok: false,
      status: 400,
      error: searchRes.answer,
      code: 'INVALID_LOCATION',
    };
  }

  return {
    ok: true,
    answer: aiAnswer || searchRes.answer,
    source: `${chatSource}_nearby`,
    cards: searchRes.cards || [],
    needsLocationAction: Boolean(searchRes.needsLocationAction),
    locationStatus: searchRes.locationStatus || null,
    searchMeta: {
      category: searchRes.category,
      anchor: searchRes.anchor,
      anchorLabel: searchRes.anchorLabel,
      searchedRadiusKm: searchRes.searchedRadiusKm,
      widenedFromKm: searchRes.widenedFromKm,
      externalCapReached: searchRes.externalCapReached,
      providerFailed: searchRes.providerFailed,
      osrmUsed: searchRes.osrmUsed,
      noResults: searchRes.noResults,
      limitReached: Boolean(searchRes.limitReached),
      hasMore: Boolean(searchRes.hasMore),
      offset: searchRes.offset || 0,
      totalAvailable: searchRes.totalAvailable || 0,
      searchParams: searchRes.searchParams,
      attribution: searchRes.attribution,
    },
  };
}

module.exports = {
  VALID_CATEGORIES,
  VALID_ANCHORS,
  shouldHandleAsNearbySearch,
  parseNearbyIntentDeterministic,
  checkFreeNearbyQuota,
  getExternalCallsUsedToday,
  geocodePlaceName,
  resolveSearchAnchor,
  evaluateDietStatus,
  deduplicatePlaces,
  searchTravenicDatabase,
  executeNearbySearch,
  sanitizeSearchResultForLlm,
  runSharedNearbyChat,
};
