const prisma = require('../config/database');
const { arrangeItinerary } = require('./ai.service');
const routeService = require('./routeService');

// Helper for time math
function addMinutes(timeStr, minutes) {
  if (!timeStr || typeof timeStr !== 'string' || !timeStr.includes(':')) {
    console.warn(`[addMinutes] Invalid timeStr: ${timeStr}, defaulting to 09:00`);
    timeStr = '09:00';
  }
  const [h, m] = timeStr.split(':').map(Number);
  const total = h * 60 + (m || 0) + (minutes || 0);
  const endH = Math.floor(total / 60) % 24;
  const endM = total % 60;
  return `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
}

async function generateItineraryData(tripId) {
  // 1. Fetch trip and its destinations
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: { 
      tripDays: true,
      destinations: {
        orderBy: { orderIndex: 'asc' },
        select: { destinationId: true }
      }
    }
  });

  if (!trip) throw new Error('Trip not found');

  const destinationIds = trip.destinations.map(d => d.destinationId);

  // 2. Fetch travel spots for all selected destinations
  const spots = await prisma.travelSpot.findMany({
    where: { destinationId: { in: destinationIds } },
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
      aiSummary: true
    },
    orderBy: { priorityScore: 'desc' }
  });

  if (spots.length === 0) throw new Error('No travel spots found for this destination');

  // 3. Arrangement via AI (passing all metadata)
  const arrangement = await arrangeItinerary(trip.tripDays.length, spots);

  // 4. Transform and Save
  const itineraryItems = [];
  
  for (const [dayKey, slots] of Object.entries(arrangement)) {
    const dayNumber = parseInt(dayKey.replace('day', ''));
    const day = trip.tripDays.find(d => d.dayNumber === dayNumber);
    if (!day) continue;

    const slotTimes = {
      morning: { start: '09:00', end: '12:00' },
      afternoon: { start: '14:00', end: '17:00' },
      evening: { start: '19:00', end: '21:00' }
    };

    let order = 1;
    for (const [slot, spotName] of Object.entries(slots)) {
      const spot = spots.find(s => s.name.toLowerCase() === spotName.toLowerCase());
      if (!spot) continue;

      itineraryItems.push({
        orderIndex: order++,
        startTime: slotTimes[slot].start,
        endTime: slotTimes[slot].end,
        tripDayId: day.id,
        travelSpotId: spot.id,
        notes: `AI suggested ${slot} visit based on priority and slot preference.`
      });
    }
  }

  // Delete old itinerary items
  await prisma.itineraryItem.deleteMany({
    where: {
      tripDay: { tripId }
    }
  });

  // Save new items
  await prisma.itineraryItem.createMany({
    data: itineraryItems
  });

  return arrangement;
}

async function generateDaySlots(dayId) {
  // Check if slots already exist for this day
  const existingSlots = await prisma.slot.findMany({
    where: { dayId }
  });

  if (existingSlots.length > 0) {
    return existingSlots;
  }

  const day = await prisma.itineraryDay.findUnique({
    where: { id: dayId },
    include: { trip: { include: { startDetails: true } } }
  });

  if (!day) throw new Error('Day not found');

  const isFirstDay = day.dayNumber === 1;
  const arrivalTime = day.trip.startDetails?.arrivalTime;
  
  let arrivalMinutes = 0;
  if (isFirstDay && arrivalTime) {
    const arrival = new Date(arrivalTime);
    arrivalMinutes = arrival.getHours() * 60 + arrival.getMinutes() + 30; // 30 min buffer
  }

  const formatTime = (mins) => {
    const h = Math.floor(mins / 60) % 24;
    const m = mins % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };

  const slotData = [
    {
      dayId,
      slotType: 'MORNING',
      startTime: isFirstDay && arrivalMinutes > 540 ? formatTime(arrivalMinutes) : '09:00',
      endTime: '12:00',
      position: 1
    },
    {
      dayId,
      slotType: 'AFTERNOON',
      startTime: isFirstDay && arrivalMinutes > 750 ? formatTime(Math.max(arrivalMinutes, 750)) : '12:30',
      endTime: '16:00',
      position: 2
    },
    {
      dayId,
      slotType: 'EVENING',
      startTime: isFirstDay && arrivalMinutes > 990 ? formatTime(Math.max(arrivalMinutes, 990)) : '16:30',
      endTime: '19:00',
      position: 3
    }
  ];

  // Using a transaction for atomic slot creation
  const createdSlots = await prisma.$transaction(
    slotData.map(data => prisma.slot.create({ data }))
  );

  return createdSlots;
}

async function addSpotBlock(slotId, spotId, dayId = null, slotType = null) {
  // 1. Fetch spot info
  const spot = await prisma.travelSpot.findUnique({ where: { id: spotId } });
  if (!spot) throw new Error('Spot not found');

  let slot = null;

  // 2. Try to find the slot
  if (slotId) {
    slot = await prisma.slot.findUnique({ 
      where: { id: slotId },
      include: { day: true }
    });
  } else if (dayId && slotType) {
    // If no slotId, find by dayId and slotType
    slot = await prisma.slot.findFirst({
      where: { dayId, slotType },
      include: { day: true }
    });

    // If still not found, create it!
    if (!slot) {
      console.log(`[addSpotBlock] Slot not found for Day: ${dayId}, Type: ${slotType}. Creating...`);
      // Define default times based on type
      const times = {
        'MORNING': { start: '08:00', end: '12:00' },
        'AFTERNOON': { start: '12:00', end: '17:00' },
        'EVENING': { start: '17:00', end: '22:00' }
      };
      const { start, end } = times[slotType] || { start: '09:00', end: '10:00' };

      slot = await prisma.slot.create({
        data: {
          dayId,
          slotType,
          startTime: start,
          endTime: end,
          position: slotType === 'MORNING' ? 1 : slotType === 'AFTERNOON' ? 2 : 3
        },
        include: { day: true }
      });
      slotId = slot.id; // Update slotId for subsequent operations
    } else {
      slotId = slot.id;
    }
  }

  if (slot) {
    const lastBlock = await prisma.block.findFirst({
      where: { slotId },
      orderBy: { orderIndex: 'desc' }
    });

    const duration = spot.visitDurationMinutes || 60;
    const orderIndex = (lastBlock?.orderIndex || 0) + 1;
    let startTime = lastBlock?.endTime || slot.startTime || '09:00';
    let endTime = addMinutes(startTime, duration);

    console.log(`[addSpotBlock] Creating block: ${spot.name}, Slot: ${slotId}, Start: ${startTime}, End: ${endTime}`);

    await prisma.$transaction(async (tx) => {
      await tx.block.create({
        data: {
          slotId,
          blockType: 'SPOT',
          spotId,
          title: spot.name,
          description: spot.description,
          startTime,
          endTime,
          duration,
          orderIndex
        }
      });
    });

    // await recalculateDayRoutes(slot.dayId);

    return await prisma.slot.findUnique({
      where: { id: slotId },
      include: {
        blocks: {
          orderBy: { orderIndex: 'asc' },
          include: { spot: true }
        }
      }
    });
  }

  // 3. Try legacy ItinerarySlot
  const legacySlot = await prisma.itinerarySlot.findUnique({
    where: { id: slotId },
    include: { 
      spots: { 
        orderBy: { visitOrder: 'desc' },
        take: 1
      }
    }
  });

  if (legacySlot) {
    const lastSpot = legacySlot.spots[0];
    const visitOrder = (lastSpot?.visitOrder || 0) + 1;

    await prisma.itinerarySpot.create({
      data: {
        slotId: slotId,
        spotId: spotId,
        visitOrder: visitOrder,
        travelMinutesFromPrevious: 0
      }
    });

    // Return current legacy slot as a compatible "modern" slot object
    const updatedLegacySlot = await prisma.itinerarySlot.findUnique({
      where: { id: slotId },
      include: {
        spots: {
          orderBy: { visitOrder: 'asc' },
          include: { spot: true }
        }
      }
    });

    return {
      id: updatedLegacySlot.id,
      slot_type: updatedLegacySlot.slotType,
      start_time: updatedLegacySlot.startTime,
      end_time: updatedLegacySlot.endTime,
      blocks: updatedLegacySlot.spots.map((is, idx) => ({
        id: is.id,
        block_type: 'SPOT',
        spot_id: is.spot.id,
        name: is.spot.name,
        image: is.spot.imageUrl,
        visit_duration: is.spot.visitDurationMinutes,
        startTime: is.startTime || '00:00',
        endTime: is.endTime || '00:00',
        description: is.spot.description,
        orderIndex: idx,
        latitude: is.spot.latitude,
        longitude: is.spot.longitude
      }))
    };
  }

  throw new Error('Slot not found');
}

async function recalculateDayRoutes(dayId, startTimeMinutes = null) {
  console.log(`[recalculateDayRoutes] Starting for dayId: ${dayId}`);
  try {
  return await prisma.$transaction(async (tx) => {
    const day = await tx.itineraryDay.findUnique({
      where: { id: dayId },
      include: { trip: { include: { startDetails: true } } }
    });

    if (!day) {
      console.error(`[recalculateDayRoutes] Day not found: ${dayId}`);
      return;
    }

    const isFirstDay = day.dayNumber === 1;
    const arrivalTime = day.trip.startDetails?.arrivalTime;
    let arrivalMinutes = 0;
    if (isFirstDay && arrivalTime) {
      const arrival = new Date(arrivalTime);
      arrivalMinutes = arrival.getHours() * 60 + arrival.getMinutes() + 30; // 30 min buffer
    }

    const slots = await tx.slot.findMany({
      where: { dayId },
      orderBy: { position: 'asc' },
      include: {
        blocks: {
          orderBy: { orderIndex: 'asc' },
          include: {
            spot: {
              include: { destination: true }
            }
          }
        }
      }
    });

    // 1. Gather all SPOT blocks and ACTIVITY blocks across all slots to find duplicates
    const spotIdsInDay = slots.flatMap(s => s.blocks.filter(b => b.blockType === 'SPOT').map(b => b.spotId)).filter(Boolean);
    const activityBlockIds = slots.flatMap(s => s.blocks.filter(b => b.blockType === 'ACTIVITY')).map(b => {
      let meta = b.metadata;
      if (typeof meta === 'string') {
        try { meta = JSON.parse(meta); } catch (e) {}
      }
      return meta?.activityId;
    }).filter(Boolean);

    const dayActivities = await tx.activity.findMany({
      where: { id: { in: activityBlockIds } }
    });

    let currentTimeMinutes = startTimeMinutes !== null ? startTimeMinutes : (isFirstDay ? Math.max(540, arrivalMinutes) : 540); // 9:00 AM default

    console.log(`[recalculateDayRoutes] Found ${slots.length} slots for day ${dayId}`);

    // Fetch previous day's last visited spot to support inter-destination travel blocks
    let lastSpotOfPrevDay = null;
    if (day.dayNumber > 1) {
      const prevDay = await tx.itineraryDay.findFirst({
        where: {
          tripId: day.tripId,
          dayNumber: day.dayNumber - 1
        },
        include: {
          newSlots: {
            orderBy: { position: 'desc' },
            include: {
              blocks: {
                where: { blockType: 'SPOT' },
                orderBy: { orderIndex: 'desc' },
                include: {
                  spot: {
                    include: { destination: true }
                  }
                }
              }
            }
          }
        }
      });

      if (prevDay && prevDay.newSlots.length > 0) {
        for (const prevSlot of prevDay.newSlots) {
          if (prevSlot.blocks.length > 0) {
            lastSpotOfPrevDay = prevSlot.blocks[0].spot;
            break;
          }
        }
      }
    }

    const results = [];
    let lastProcessedSpot = lastSpotOfPrevDay;

    let currentMinutes = currentTimeMinutes;
    
    for (const slot of slots) {
      // 2. Fetch existing SPOT and ACTIVITY blocks to preserve them, filtering out duplicate activity blocks
      const baseBlocks = slot.blocks.filter(b => {
        if (b.blockType === 'TRAVEL') return false;
        if (b.blockType === 'ACTIVITY') {
          let meta = b.metadata;
          if (typeof meta === 'string') {
            try { meta = JSON.parse(meta); } catch (e) {}
          }
          const actId = meta?.activityId;
          const activity = dayActivities.find(a => a.id === actId);
          if (activity && activity.travelSpotId && spotIdsInDay.includes(activity.travelSpotId)) {
            console.log(`[recalculateDayRoutes] Pruning duplicate activity block: ${b.title} (spot ${activity.travelSpotId} is present)`);
            return false;
          }
        }
        return true;
      });

      // 3. Clear ALL blocks for this slot to start fresh
      await tx.block.deleteMany({
        where: { slotId: slot.id }
      });

      // 4. Align currentMinutes with slot startTime if configured
      let slotStartTimeMinutes = currentMinutes;
      if (slot.startTime) {
        const [sh, sm] = slot.startTime.split(':').map(Number);
        if (!isNaN(sh) && !isNaN(sm)) {
          slotStartTimeMinutes = sh * 60 + sm;
        }
      }
      currentMinutes = Math.max(currentMinutes, slotStartTimeMinutes);

      // Update slot start/end if they exist
      const slotStartTime = `${String(Math.floor(currentMinutes / 60)).padStart(2, '0')}:${String(currentMinutes % 60).padStart(2, '0')}`;
      
      const formatTime = (mins) => {
        const h = Math.floor(mins / 60) % 24;
        const m = mins % 60;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      };

      let currentOrder = 1;

      for (let i = 0; i < baseBlocks.length; i++) {
        const curr = baseBlocks[i];

        // 4. Insert TRAVEL block if there's a previous spot (even from a previous slot/day)
        if (lastProcessedSpot && curr.spotId && curr.spot) {
          const isFromPrevDay = lastProcessedSpot === lastSpotOfPrevDay;
          const isDestChange = lastProcessedSpot.destinationId !== curr.spot.destinationId;

          if (!isFromPrevDay || isDestChange) {
            const route = await routeService.getRouteBetweenSpots(lastProcessedSpot, curr.spot);
            const travelDuration = route?.travelTimeMinutes || 30;

            const travelStartTime = formatTime(currentMinutes);
            const travelEndTime = formatTime(currentMinutes + travelDuration);
            
            await tx.block.create({
              data: {
                slotId: slot.id,
                blockType: 'TRAVEL',
                fromSpotId: lastProcessedSpot.id,
                toSpotId: curr.spotId,
                title: isDestChange ? `Travel to ${curr.spot?.destination?.name || curr.title}` : `Travel to ${curr.title || 'Next Spot'}`,
                description: `Estimated ${travelDuration} mins`,
                startTime: travelStartTime,
                duration: travelDuration,
                endTime: travelEndTime,
                distanceKm: route?.distanceKm || 0,
                travelTimeMinutes: travelDuration,
                orderIndex: currentOrder++,
                metadata: { geometry: route?.geometry },
                travelType: isDestChange ? 'inter_destination' : 'intra_destination'
              }
            });

            currentMinutes += travelDuration;
          }
        }

        // 5. Create the preserved block with new timing and order
        const startTime = formatTime(currentMinutes);
        const duration = curr.duration || 60;
        const endTimeMinutes = currentMinutes + duration;
        const endTime = formatTime(endTimeMinutes);
        const orderIndex = currentOrder++;

        console.log(`[recalculateDayRoutes] Creating preserved block: ${curr.title}, Slot: ${slot.id}, Start: ${startTime}, End: ${endTime}`);
        await tx.block.create({
          data: {
            slotId: slot.id,
            blockType: curr.blockType,
            spotId: curr.spotId,
            title: curr.title,
            description: curr.description,
            startTime,
            endTime,
            duration,
            orderIndex,
            metadata: curr.metadata
          }
        });

        currentMinutes = endTimeMinutes;
        if (curr.spotId && curr.spot) {
          lastProcessedSpot = curr.spot;
        }
      }

      results.push({ slotId: slot.id, blocksCount: baseBlocks.length });
    }

    return results;
  });
  } catch (err) {
    console.error(`[recalculateDayRoutes] CRITICAL ERROR:`, err);
    throw err;
  }
}

/**
 * Removes a block from a slot and recalculates the day's routes.
 * Handles both modern 'Block' model and intermediate 'ItinerarySpot' model.
 * @param {string} blockId - ID of the block or itinerary spot to remove
 */
async function removeBlock(blockId) {
  // 1. Try modern Block model first
  const block = await prisma.block.findUnique({
    where: { id: blockId }
  });

  if (block) {
    const slot = await prisma.slot.findUnique({
      where: { id: block.slotId }
    });

    await prisma.block.delete({
      where: { id: blockId }
    });

    // Recalculate routes for the entire day to ensure consistency
    if (slot) {
      return await recalculateDayRoutes(slot.dayId);
    }
    return { message: 'Block deleted, but slot not found for recalculation.' };
  }

  // 2. Try intermediate ItinerarySpot model
  const itinerarySpot = await prisma.itinerarySpot.findUnique({
    where: { id: blockId },
    include: { slot: true }
  });

  if (itinerarySpot) {
    await prisma.itinerarySpot.delete({
      where: { id: blockId }
    });

    // For legacy/intermediate, we might call rebuildDayTimeline or a similar logic
    // But for now, let's just use the same pattern if possible or return success
    // Note: ItinerarySlot is linked to ItineraryDay via dayId
    if (itinerarySpot.slot) {
      // We don't have a specific 'recalculate' for legacy spots yet, 
      // but deleting it is the first step to fixing the "remove failed" error.
      return { message: 'Legacy spot removed successfully.', dayId: itinerarySpot.slot.dayId };
    }
    return { message: 'Legacy spot removed.' };
  }

  throw new Error('Block or Spot not found');
}
async function migrateDayToModern(dayId) {
  const day = await prisma.itineraryDay.findUnique({
    where: { id: dayId },
    include: { slots: { include: { spots: { orderBy: { visitOrder: 'asc' }, include: { spot: true } } } } }
  });
  if (!day) return;

  for (const legacySlot of day.slots) {
    let modernSlot = await prisma.slot.findFirst({
      where: { dayId: day.id, slotType: legacySlot.slotType }
    });

    if (!modernSlot) {
      modernSlot = await prisma.slot.create({
        data: {
          dayId: day.id,
          slotType: legacySlot.slotType,
          startTime: legacySlot.startTime || (legacySlot.slotType === 'MORNING' ? '09:00' : legacySlot.slotType === 'AFTERNOON' ? '12:00' : '17:00'),
          endTime: legacySlot.endTime || (legacySlot.slotType === 'MORNING' ? '12:00' : legacySlot.slotType === 'AFTERNOON' ? '17:00' : '22:00'),
          position: legacySlot.slotType === 'MORNING' ? 1 : legacySlot.slotType === 'AFTERNOON' ? 2 : 3
        }
      });

      for (const [index, lSpot] of legacySlot.spots.entries()) {
        await prisma.block.create({
          data: {
            slotId: modernSlot.id,
            blockType: 'SPOT',
            spotId: lSpot.spotId,
            title: lSpot.spot.name,
            description: lSpot.spot.description,
            startTime: modernSlot.startTime,
            endTime: addMinutes(modernSlot.startTime, lSpot.spot.visitDurationMinutes || 60),
            duration: lSpot.spot.visitDurationMinutes || 60,
            orderIndex: index + 1
          }
        });
      }
    }
  }
}

async function addActivityBlock(slotId, activityId) {
  let [activity, slot] = await Promise.all([
    prisma.activity.findUnique({ where: { id: activityId } }),
    prisma.slot.findUnique({ where: { id: slotId } })
  ]);

  if (!activity) throw new Error('Activity not found');

  if (!slot) {
    const legacySlot = await prisma.itinerarySlot.findUnique({ where: { id: slotId } });
    if (legacySlot) {
      await migrateDayToModern(legacySlot.dayId);
      slot = await prisma.slot.findFirst({
        where: { dayId: legacySlot.dayId, slotType: legacySlot.slotType }
      });
      if (slot) slotId = slot.id;
    }
  }

  if (!slot) throw new Error('Slot not found');

  // 1. Check if the day already contains a SPOT block for the parent spot of this activity
  if (activity.travelSpotId) {
    const spotInDay = await prisma.block.findFirst({
      where: {
        slot: { dayId: slot.dayId },
        blockType: 'SPOT',
        spotId: activity.travelSpotId
      }
    });

    if (spotInDay) {
      console.log(`[addActivityBlock] Spot ${activity.travelSpotId} already exists in day ${slot.dayId}. Skipping duplicate activity block.`);
      await recalculateDayRoutes(slot.dayId);
      return await prisma.slot.findUnique({
        where: { id: slotId },
        include: { blocks: { orderBy: { orderIndex: 'asc' } } }
      });
    }
  }

  // 2. Check if this activity is already in this slot to prevent duplicates (DB-agnostic)
  const slotBlocks = await prisma.block.findMany({
    where: { slotId }
  });

  const existingBlock = slotBlocks.find(b => {
    if (b.blockType !== 'ACTIVITY') return false;
    let meta = b.metadata;
    if (typeof meta === 'string') {
      try { meta = JSON.parse(meta); } catch (e) {}
    }
    return meta && meta.activityId === activityId;
  });

  if (existingBlock) {
    return await prisma.slot.findUnique({
      where: { id: slotId },
      include: { blocks: { orderBy: { orderIndex: 'asc' } } }
    });
  }

  const lastBlock = await prisma.block.findFirst({
    where: { slotId },
    orderBy: { orderIndex: 'desc' }
  });

  const duration = activity.durationMinutes || 60;
  const orderIndex = (lastBlock?.orderIndex || 0) + 1;
  const startTime = lastBlock?.endTime || slot.startTime || '09:00';
  const endTime = addMinutes(startTime, duration);

  const block = await prisma.block.create({
    data: {
      slotId,
      blockType: 'ACTIVITY',
      title: activity.name,
      description: activity.description,
      startTime,
      endTime,
      duration,
      orderIndex,
      metadata: { activityId }
    }
  });

  // Recalculate routes for the day to ensure travel blocks are correctly placed
  await recalculateDayRoutes(slot.dayId);

  return await prisma.slot.findUnique({
    where: { id: slotId },
    include: {
      blocks: {
        orderBy: { orderIndex: 'asc' }
      }
    }
  });
}

module.exports = { 
  generateItineraryData, 
  generateDaySlots, 
  addSpotBlock, 
  removeBlock,
  addActivityBlock,
  migrateDayToModern,
  recalculateDayRoutes 
};
