const prisma = require('../config/database');
const { clusterSpotsByDistance } = require('../utils/clusterSpots');
const { haversineDistance } = require('../utils/dist');
const routeService = require('./routeService');

const TRAVEL_TYPE_TAGS = {
  adventure: ['trek', 'canyon', 'cave', 'boating', 'adventure', 'hiking', 'rafting', 'climbing', 'safari'],
  leisure: ['lake', 'park', 'relaxation', 'scenic', 'resort', 'spa', 'beach', 'leisure', 'boating', 'garden'],
  culture: ['temple', 'museum', 'historical', 'palace', 'monument', 'culture', 'heritage', 'market', 'religious', 'village', 'art'],
  nature: ['nature', 'waterfall', 'lake', 'canyon', 'park', 'scenic', 'trek', 'viewpoint', 'forest', 'wildlife', 'garden', 'beach']
};

function getSpotMatchingTagsCount(spot, travelType) {
  if (!travelType) return 0;
  
  let types = [];
  if (Array.isArray(travelType)) {
    types = travelType;
  } else if (typeof travelType === 'string') {
    const trimmed = travelType.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        types = JSON.parse(trimmed);
      } catch (e) {
        types = [trimmed];
      }
    } else {
      types = trimmed.split(',').map(s => s.trim()).filter(Boolean);
    }
  } else {
    types = [String(travelType)];
  }

  const uniqueTargetTags = new Set();
  for (const t of types) {
    const typeKey = t.toLowerCase();
    const tags = TRAVEL_TYPE_TAGS[typeKey] || [];
    for (const tag of tags) {
      uniqueTargetTags.add(tag.toLowerCase());
    }
  }
  
  let spotTags = [];
  if (spot.tags) {
    if (typeof spot.tags === 'string') {
      try {
        spotTags = JSON.parse(spot.tags);
      } catch (e) {
        spotTags = [];
      }
    } else if (Array.isArray(spot.tags)) {
      spotTags = spot.tags;
    }
  }

  const spotType = (spot.type || '').toLowerCase();
  let count = 0;
  for (const t of spotTags) {
    if (uniqueTargetTags.has(t.toLowerCase())) {
      count++;
    }
  }
  if (uniqueTargetTags.has(spotType)) {
    count += 2;
  }
  return count;
}



/**
 * Nearest-Neighbor sort: Orders spots to minimize total travel distance.
 * Starts from the highest-priority spot, then greedily picks the closest next.
 */
function nearestNeighborSort(spots) {
  if (spots.length <= 1) return spots;
  const sorted = [...spots].sort((a, b) => b.priorityScore - a.priorityScore);
  const ordered = [sorted[0]];
  const remaining = new Set(sorted.slice(1));
  while (remaining.size > 0) {
    const last = ordered[ordered.length - 1];
    let nearestSpot = null, nearestDist = Infinity;
    for (const candidate of remaining) {
      const dist = haversineDistance(last.latitude, last.longitude, candidate.latitude, candidate.longitude);
      if (dist < nearestDist) { nearestDist = dist; nearestSpot = candidate; }
    }
    ordered.push(nearestSpot);
    remaining.delete(nearestSpot);
  }
  return ordered;
}

/**
 * Controlled variation: Takes top `poolSize` scored spots as quality pool,
 * then randomly samples `count` from them (Fisher-Yates shuffle on pool slice).
 * Guarantees high quality + different output per generation.
 *
 * @param {Array} sortedPool - Spots pre-sorted by priorityScore descending.
 * @param {number} count - Number of spots to select.
 * @param {number} poolSize - Max candidates to consider (default 10).
 * @returns {Array}
 */
function weightedRandomSample(sortedPool, count, poolSize = 10) {
  const pool = sortedPool.slice(0, poolSize);
  // Fisher-Yates shuffle on the pool
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

/**
 * Smart Itinerary Generator Service
 */
async function generateSmartItinerary(tripId) {
  // 1. Fetch Trip Details
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      destinations: {
        orderBy: { orderIndex: 'asc' },
        select: { destinationId: true }
      },
      startDetails: true
    }
  });

  if (!trip) throw new Error('Trip not found');

  const diffTime = Math.abs(trip.endDate - trip.startDate);
  const tripDaysCount = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
  const destinationIds = trip.destinations.map(d => d.destinationId);

  // 1.1 Style Configuration
  const styleConfigs = {
    relaxed: { 
      maxSpots: 3, 
      distribution: [1, 1, 1], 
      preferredTypes: ['viewpoint', 'park', 'village', 'market', 'lake', 'temple'],
      visitMultiplier: 1.5
    },
    balanced: { 
      maxSpots: 5, 
      distribution: [2, 2, 1], 
      preferredTypes: [],
      visitMultiplier: 1.0
    },
    packed: { 
      maxSpots: 10, 
      distribution: [4, 3, 3], 
      preferredTypes: [],
      visitMultiplier: 0.7
    }
  };

  const style = (trip.travelStyle || 'balanced').toLowerCase();
  const config = styleConfigs[style] || styleConfigs.balanced;

  // 1.2 Theme Definitions (for single destination variety)
  const DAY_THEMES = [
    { name: 'City & Culture', types: ['market', 'museum', 'temple', 'park'] },
    { name: 'Adventure & Nature', types: ['trek', 'cave', 'waterfall'] },
    { name: 'Scenic & Relaxation', types: ['viewpoint', 'village', 'lake'] }
  ];

  // 1.3 Generate Day-Destination Map (Block-based distribution for logical travel)
  const dayDestMap = {};
  const totalDests = destinationIds.length;
  const baseDaysPerDest = Math.floor(tripDaysCount / totalDests);
  let remainingDays = tripDaysCount % totalDests;

  let currentDay = 1;
  for (let i = 0; i < totalDests; i++) {
    let daysForThisDest = baseDaysPerDest + (remainingDays > 0 ? 1 : 0);
    if (remainingDays > 0) remainingDays--;

    for (let j = 0; j < daysForThisDest; j++) {
      if (currentDay <= tripDaysCount) {
        dayDestMap[currentDay] = destinationIds[i];
        currentDay++;
      }
    }
  }

  // 2. Fetch Travel Spots for destinations
  const spots = await prisma.travelSpot.findMany({
    where: { destinationId: { in: destinationIds } },
  });

  if (spots.length === 0) {
    throw new Error('No travel spots found for the specified destinations.');
  }

  const usedSpotIds = new Set();
  const results = [];

  // 5. Persistence (Transaction)
  return await prisma.$transaction(async (tx) => {
    await tx.itineraryDay.deleteMany({ where: { tripId } });

    for (let i = 0; i < tripDaysCount; i++) {
      const dayNumber = i + 1;
      const dayDate = new Date(trip.startDate);
      dayDate.setDate(dayDate.getDate() + i);

      const targetDestId = dayDestMap[dayNumber];
      
      // Filter spots for this specific destination
      let availableSpots = spots.filter(s => s.destinationId === targetDestId && !usedSpotIds.has(s.id));
      
      // Fallback: If no fresh spots, allow reuse
      if (availableSpots.length === 0) {
        availableSpots = spots.filter(s => s.destinationId === targetDestId);
      }

      if (availableSpots.length === 0) continue;

      // Single Destination Theme Logic
      let currentThemeTypes = [];
      if (destinationIds.length === 1) {
        const theme = DAY_THEMES[(dayNumber - 1) % DAY_THEMES.length];
        currentThemeTypes = theme.types;
      }

      // Apply style-based filtering/prioritization
      if (config.minPriority) {
        const filtered = availableSpots.filter(s => s.priorityScore >= config.minPriority);
        if (filtered.length >= config.maxSpots) availableSpots = filtered;
      }

      // Sort with Travel Type tags, Theme and Type prioritization
      availableSpots.sort((a, b) => {
        // 1. Travel Type Tag Matching (Personalization)
        const aTagsMatch = getSpotMatchingTagsCount(a, trip.travelType);
        const bTagsMatch = getSpotMatchingTagsCount(b, trip.travelType);
        if (aTagsMatch !== bTagsMatch) return bTagsMatch - aTagsMatch;

        // 2. Style preferred types (global)
        const aStylePref = config.preferredTypes.includes(a.type.toLowerCase()) ? 1 : 0;
        const bStylePref = config.preferredTypes.includes(b.type.toLowerCase()) ? 1 : 0;
        if (aStylePref !== bStylePref) return bStylePref - aStylePref;

        // 3. Day Theme preferred types (if single destination)
        const aThemePref = currentThemeTypes.includes(a.type.toLowerCase()) ? 1 : 0;
        const bThemePref = currentThemeTypes.includes(b.type.toLowerCase()) ? 1 : 0;
        if (aThemePref !== bThemePref) return bThemePref - aThemePref;

        // 4. Priority Score
        return b.priorityScore - a.priorityScore;
      });

      // 3. Geographic Clustering
      const clusters = clusterSpotsByDistance(availableSpots, 15);

      // 3a. Controlled variation with intra-day type avoidance
      const dailySpots = [];
      let spotsToPick = config.maxSpots;
      const usedTypesInDay = new Set();

      for (const cluster of clusters) {
        const remaining = spotsToPick - dailySpots.length;
        if (remaining <= 0) break;

        // Sort cluster by priority
        const qualityPool = [...cluster.spots].sort((a, b) => {
          // Re-apply travelType tag matching and theme preference within cluster
          const aTagsMatch = getSpotMatchingTagsCount(a, trip.travelType);
          const bTagsMatch = getSpotMatchingTagsCount(b, trip.travelType);
          if (aTagsMatch !== bTagsMatch) return bTagsMatch - aTagsMatch;

          const aThemePref = currentThemeTypes.includes(a.type.toLowerCase()) ? 1 : 0;
          const bThemePref = currentThemeTypes.includes(b.type.toLowerCase()) ? 1 : 0;
          if (aThemePref !== bThemePref) return bThemePref - aThemePref;

          return b.priorityScore - a.priorityScore;
        });

        // Pick spots, trying to avoid duplicate types if possible
        const topCandidates = qualityPool.slice(0, 10);
        // Shuffle candidates for variation
        for (let j = topCandidates.length - 1; j > 0; j--) {
          const k = Math.floor(Math.random() * (j + 1));
          [topCandidates[j], topCandidates[k]] = [topCandidates[k], topCandidates[j]];
        }

        for (const spot of topCandidates) {
          if (dailySpots.length >= spotsToPick) break;
          
          // If we haven't used this type today, or we are low on options, take it
          const type = spot.type.toLowerCase();
          if (!usedTypesInDay.has(type) || qualityPool.length < remaining * 2) {
            dailySpots.push(spot);
            usedTypesInDay.add(type);
          }
        }
        
        // Final pass if we still haven't reached spotsToPick
        if (dailySpots.length < spotsToPick && cluster === clusters[clusters.length - 1]) {
           for (const spot of topCandidates) {
             if (dailySpots.length >= spotsToPick) break;
             if (!dailySpots.find(s => s.id === spot.id)) {
               dailySpots.push(spot);
             }
           }
        }
      }

      // 4. Nearest-Neighbor ordering to minimize intra-day travel
      const orderedSpots = nearestNeighborSort(dailySpots);
      dailySpots.length = 0;
      dailySpots.push(...orderedSpots);

      // Track used spots for multi-destination/multi-day trips
      dailySpots.forEach(s => usedSpotIds.add(s.id));

      const itineraryDay = await tx.itineraryDay.create({
        data: {
          tripId,
          dayNumber,
          date: dayDate,
          destinationId: targetDestId
        }
      });

      const spotsInSlot = { MORNING: 0, AFTERNOON: 0, EVENING: 0 };

      const slotConfigs = [
        { type: 'MORNING', start: 540, end: 750 },   // 09:00 - 12:30
        { type: 'AFTERNOON', start: 810, end: 1020 }, // 13:30 - 17:00
        { type: 'EVENING', start: 1080, end: 1260 }   // 18:00 - 21:00
      ];

      const formatTime = (mins) => {
        const h = Math.floor(mins / 60) % 24;
        const m = Math.floor(mins % 60);
        return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
      };

      let currentSlotIdx = 0;
      let currentTime = slotConfigs[0].start;

      // --- Adjustment for Arrival Time on Day 1 ---
      if (dayNumber === 1 && trip.startDetails?.arrivalTime) {
        const arrival = new Date(trip.startDetails.arrivalTime);
        const arrivalMinutes = arrival.getHours() * 60 + arrival.getMinutes();
        const buffer = 30; // 30 mins buffer for check-in/freshening up
        
        // Only bump currentTime if arrival + buffer is later than default start
        if (arrivalMinutes + buffer > currentTime) {
          currentTime = arrivalMinutes + buffer;
          
          // Advance currentSlotIdx if the new currentTime overflows the current slot
          while (currentSlotIdx < 3 && currentTime > slotConfigs[currentSlotIdx].end - 30) { 
            // -30 because we need at least 30 mins in a slot to do anything
            currentSlotIdx++;
            if (currentSlotIdx < 3) {
              currentTime = Math.max(currentTime, slotConfigs[currentSlotIdx].start);
            }
          }
        }
      }
      // --------------------------------------------

      let prevSpot = null;
      let blockOrder = 0;

      // --- External Reservations Block ---
      const dayReservations = (trip.externalReservations || []).filter(res => {
        if (!res.startTime) return false;
        const resDate = new Date(res.startTime);
        return resDate.toDateString() === dayDate.toDateString();
      });

      if (dayReservations.length > 0) {
        let resSlot = await tx.slot.findFirst({
          where: { dayId: itineraryDay.id, slotType: 'MORNING' }
        });
        if (!resSlot) {
          resSlot = await tx.slot.create({
            data: {
              dayId: itineraryDay.id,
              slotType: 'MORNING',
              position: 0,
              startTime: '00:00',
              endTime: '23:59'
            }
          });
        }
        for (let r = 0; r < dayReservations.length; r++) {
          const res = dayReservations[r];
          await tx.block.create({
            data: {
              slotId: resSlot.id,
              blockType: 'ACTIVITY',
              title: `${res.providerName || 'Booking'}: ${res.type}`,
              description: `Ref: ${res.bookingRef || 'N/A'}. From ${res.startLocation || 'N/A'} to ${res.endLocation || 'N/A'}. ${res.notes || ''}`,
              startTime: res.startTime ? new Date(res.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : null,
              endTime: res.endTime ? new Date(res.endTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : null,
              duration: 60,
              orderIndex: blockOrder++,
              metadata: { isExternalReservation: true }
            }
          });
        }
      }

      // --- Inter-Destination Travel Block ---
      if (dayNumber > 1 && dayDestMap[dayNumber] !== dayDestMap[dayNumber - 1]) {
        const prevDest = await tx.destination.findUnique({ where: { id: dayDestMap[dayNumber - 1] } });
        const currDest = await tx.destination.findUnique({ where: { id: targetDestId } });
        
        const travelMinutes = 180; // Estimated 3 hours for inter-city travel

        let slot = await tx.slot.findFirst({
          where: { dayId: itineraryDay.id, slotType: slotConfigs[0].type }
        });

        if (!slot) {
          slot = await tx.slot.create({
            data: {
              dayId: itineraryDay.id,
              slotType: slotConfigs[0].type,
              startTime: formatTime(slotConfigs[0].start),
              endTime: formatTime(slotConfigs[0].end),
              position: 0
            }
          });
        }

        await tx.block.create({
          data: {
            slotId: slot.id,
            blockType: 'TRAVEL',
            title: `Travel: ${prevDest.name} to ${currDest.name}`,
            description: `Inter-city journey from ${prevDest.name} to your next destination.`,
            travelType: 'inter_destination',
            startTime: formatTime(currentTime),
            endTime: formatTime(currentTime + travelMinutes),
            duration: travelMinutes,
            orderIndex: blockOrder++,
          }
        });
        
        currentTime += travelMinutes;
      }
      // --------------------------------------

      for (let k = 0; k < dailySpots.length; k++) {
        const currSpot = dailySpots[k];
        
        let travelMinutes = 0;
        let routeId = null;
        let travelDistance = 0;

        // Calculate travel from previous spot
        if (prevSpot) {
          try {
            const route = await routeService.getRouteBetweenSpots(prevSpot, currSpot);
            if (route) {
              travelMinutes = route.travelTimeMinutes;
              routeId = route.id;
              travelDistance = route.distanceKm;
            }
          } catch (routeError) {
            const dist = haversineDistance(prevSpot.latitude, prevSpot.longitude, currSpot.latitude, currSpot.longitude);
            travelMinutes = Math.round((dist / 30) * 60);
            travelDistance = dist;
          }
        }

        const visitDuration = Math.round((currSpot.visitDurationMinutes || 60) * config.visitMultiplier);
        
        // In relaxed mode, we only allow 1 spot per slot
        if (style === 'relaxed') {
          while (currentSlotIdx < 3 && spotsInSlot[slotConfigs[currentSlotIdx].type] >= 1) {
            currentSlotIdx++;
            if (currentSlotIdx < 3) {
              currentTime = slotConfigs[currentSlotIdx].start;
            }
          }
        }

        // Potential timing for BOTH Travel + Visit
        let potentialEnd = currentTime + travelMinutes + visitDuration;

        // Find a slot that fits
        let fit = false;
        while (currentSlotIdx < 3 && !fit) {
          const slotConf = slotConfigs[currentSlotIdx];
          
          // Double check relaxed pacing in the loop in case currentTime jumped/advanced
          if (style === 'relaxed' && spotsInSlot[slotConf.type] >= 1) {
            currentSlotIdx++;
            if (currentSlotIdx < 3) {
              currentTime = slotConfigs[currentSlotIdx].start;
              potentialEnd = currentTime + travelMinutes + visitDuration;
            }
            continue;
          }

          // If we are before the slot start (e.g., after lunch), jump to it
          if (currentTime < slotConf.start) {
            currentTime = slotConf.start;
            potentialEnd = currentTime + travelMinutes + visitDuration;
          }

          if (potentialEnd <= slotConf.end) {
            fit = true;
          } else {
            // Overflows this slot, try next
            currentSlotIdx++;
            if (currentSlotIdx < 3) {
              currentTime = slotConfigs[currentSlotIdx].start;
              potentialEnd = currentTime + travelMinutes + visitDuration;
            }
          }
        }

        if (!fit) break; // Day is full

        // Ensure Slot exists
        let slot = await tx.slot.findFirst({
          where: { dayId: itineraryDay.id, slotType: slotConfigs[currentSlotIdx].type }
        });

        if (!slot) {
          slot = await tx.slot.create({
            data: {
              dayId: itineraryDay.id,
              slotType: slotConfigs[currentSlotIdx].type,
              startTime: formatTime(slotConfigs[currentSlotIdx].start),
              endTime: formatTime(slotConfigs[currentSlotIdx].end),
              position: currentSlotIdx
            }
          });
        }

        // 1. Create TRAVEL Block if needed
        if (travelMinutes > 0 && prevSpot) {
          await tx.block.create({
            data: {
              slotId: slot.id,
              blockType: 'TRAVEL',
              title: `Travel to ${currSpot.name}`,
              startTime: formatTime(currentTime),
              endTime: formatTime(currentTime + travelMinutes),
              duration: travelMinutes,
              orderIndex: blockOrder++,
              fromSpotId: prevSpot.id,
              toSpotId: currSpot.id,
              distanceKm: travelDistance,
              travelTimeMinutes: travelMinutes,
              travelType: 'intra_destination'
            }
          });
          currentTime += travelMinutes;
        }

        // 2. Create SPOT Block
        await tx.block.create({
          data: {
            slotId: slot.id,
            blockType: 'SPOT',
            spotId: currSpot.id,
            title: currSpot.name,
            startTime: formatTime(currentTime),
            endTime: formatTime(currentTime + visitDuration),
            duration: visitDuration,
            orderIndex: blockOrder++,
            description: currSpot.description
          }
        });

        spotsInSlot[slotConfigs[currentSlotIdx].type]++;
        usedSpotIds.add(currSpot.id);
        currentTime += visitDuration;
        prevSpot = currSpot;
      }

      // Final Fetch for consistency
      const fullDay = await tx.itineraryDay.findUnique({
        where: { id: itineraryDay.id },
        include: {
          newSlots: {
            orderBy: { position: 'asc' },
            include: {
              blocks: {
                orderBy: { orderIndex: 'asc' },
                include: { 
                  spot: true,
                  fromSpot: true,
                  toSpot: true
                }
              }
            }
          }
        }
      });
      results.push(fullDay);
    }

    return results;
  }, {
    timeout: 30000 
  });
}

module.exports = { generateSmartItinerary };
