const prisma = require('../config/database');
const { generateItineraryData, generateDaySlots, addSpotBlock, recalculateDayRoutes, removeBlock, addActivityBlock } = require('../services/itinerary.service');
const logger = require('../utils/logger');
const { addItineraryItemSchema, reorderItinerarySchema } = require('../utils/validators');
const { getVirtualGuideAdvice } = require('../services/ai.service');

// GET /trips/:id/itinerary — Fetch existing itinerary
async function getTripItinerary(req, res) {
  try {
    const { id } = req.params;

    const trip = await prisma.trip.findUnique({
      where: { id },
      include: {
        tripDays: {
          orderBy: { dayNumber: 'asc' },
          include: {
            itineraryItems: {
              orderBy: { orderIndex: 'asc' },
              include: {
                travelSpot: { select: { id: true, name: true, imageUrl: true } },
                activity: { select: { id: true, name: true, price: true } },
              },
            },
          },
        },
      },
    });

    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    return res.status(200).json({ tripDays: trip.tripDays });
  } catch (error) {
    logger.error('getTripItinerary error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /itinerary/add — Add item with "Max 2 per slot" rule
async function addItineraryItem(req, res) {
  try {
    const parsed = addItineraryItemSchema.safeParse(req.body);
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors;
      const errorMsg = Object.entries(fieldErrors)
        .map(([field, msgs]) => `${field}: ${msgs.join(', ')}`)
        .join('; ');
      return res.status(400).json({ error: `Validation failed: ${errorMsg}`, details: fieldErrors });
    }

    const { tripDayId, travelSpotId, activityId, startTime, endTime, notes } = parsed.data;

    // Check trip day existence and ownership
    const tripDay = await prisma.tripDay.findUnique({
      where: { id: tripDayId },
      include: { trip: true },
    });

    if (!tripDay) return res.status(404).json({ error: 'Trip day not found.' });
    if (tripDay.trip.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    // "Max 2 activities per slot" rule
    // Defining "slot" as items on same day with same startTime
    const itemsInSlot = await prisma.itineraryItem.count({
      where: { tripDayId, startTime },
    });

    if (itemsInSlot >= 2) {
      return res.status(400).json({ error: 'Max 2 activities allowed per time slot.' });
    }

    // Get max orderIndex for the day
    const lastItem = await prisma.itineraryItem.findFirst({
      where: { tripDayId },
      orderBy: { orderIndex: 'desc' },
    });

    const orderIndex = lastItem ? lastItem.orderIndex + 1 : 1;

    const newItem = await prisma.itineraryItem.create({
      data: {
        tripDayId,
        travelSpotId,
        activityId,
        startTime,
        endTime,
        notes,
        orderIndex,
      },
      include: {
        travelSpot: { select: { name: true } },
        activity: { select: { name: true } },
      },
    });

    return res.status(201).json({ message: 'Item added to itinerary.', item: newItem });
  } catch (error) {
    logger.error('addItineraryItem error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// DELETE /itinerary/:id — Delete item
async function deleteItineraryItem(req, res) {
  try {
    const { id } = req.params;

    const item = await prisma.itineraryItem.findUnique({
      where: { id },
      include: { tripDay: { include: { trip: true } } },
    });

    if (!item) return res.status(404).json({ error: 'Item not found.' });
    if (item.tripDay.trip.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    await prisma.itineraryItem.delete({ where: { id } });

    return res.status(200).json({ message: 'Item removed from itinerary.' });
  } catch (error) {
    logger.error('deleteItineraryItem error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// PATCH /itinerary/reorder — Reorder items
async function reorderItineraryItems(req, res) {
  try {
    const parsed = reorderItinerarySchema.safeParse(req.body);
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors;
      const errorMsg = Object.entries(fieldErrors)
        .map(([field, msgs]) => `${field}: ${msgs.join(', ')}`)
        .join('; ');
      return res.status(400).json({ error: `Validation failed: ${errorMsg}`, details: fieldErrors });
    }

    const { items } = parsed.data;

    // Use a transaction to update multiple items
    await prisma.$transaction(
      items.map((item) =>
        prisma.itineraryItem.update({
          where: { id: item.id },
          data: { orderIndex: item.orderIndex },
        })
      )
    );

    return res.status(200).json({ message: 'Itinerary reordered successfully.' });
  } catch (error) {
    logger.error('reorderItineraryItems error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

async function generateItinerary(req, res) {
  try {
    const { id } = req.params;
    const arrangement = await generateItineraryData(id);

    return res.status(200).json({
      message: 'Itinerary generated successfully.',
      itinerary: arrangement,
    });
  } catch (error) {
    logger.error('Itinerary generation error:', error);
    return res.status(500).json({ error: error.message || 'Failed to generate itinerary.' });
  }
}

async function getDayGuide(req, res) {
  try {
    const { tripDayId } = req.params;

    const tripDay = await prisma.tripDay.findUnique({
      where: { id: tripDayId },
      include: {
        trip: {
          include: {
            destination: { select: { name: true } }
          }
        },
        itineraryItems: {
          orderBy: { orderIndex: 'asc' },
          include: {
            travelSpot: {
              include: {
                activities: true,
                routesFrom: true,
              }
            },
            activity: true,
          }
        }
      }
    });

    if (!tripDay) return res.status(404).json({ error: 'Trip day not found.' });
    if (tripDay.trip.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    // Format response and calculate logistics
    const spots = tripDay.itineraryItems.map((item, idx) => {
      const spot = item.travelSpot;
      let distanceFromPrev = null;
      let transportMode = 'car';

      if (idx > 0) {
        const prevSpot = tripDay.itineraryItems[idx - 1].travelSpot;
        if (prevSpot && spot) {
          const route = prevSpot.routesFrom.find(r => r.toSpotId === spot.id);
          if (route) {
            distanceFromPrev = `${route.distanceKm} km`;
            transportMode = route.travelMode;
          }
        }
      }

      return {
        id: item.id,
        name: spot?.name || item.activity?.name || 'Unknown Activity',
        lat: spot?.latitude,
        lng: spot?.longitude,
        time: item.startTime,
        endTime: item.endTime,
        description: spot?.description || item.activity?.description || item.notes,
        image: spot?.imageUrl || item.activity?.imageUrl || 'https://images.unsplash.com/photo-1596422846543-75c6fc18a593?w=800&q=80',
        bestVisitTime: spot?.bestTimeToVisit || 'Flexible',
        entryFees: item.activity ? `₹${item.activity.price}` : (spot?.activities?.[0] ? `₹${spot.activities[0].price}` : 'Free'),
        distanceFromPrev,
        transportMode,
        proTip: item.notes || 'Carry water and wear comfortable shoes.',
        activities: spot?.activities?.map(a => ({
          id: a.id,
          name: a.name,
          price: a.price,
          description: a.description,
          isBookable: a.isBookable
        })) || (item.activity ? [{
          id: item.activity.id,
          name: item.activity.name,
          price: item.activity.price,
          description: item.activity.description,
          isBookable: item.activity.isBookable
        }] : [])
      };
    });

    return res.status(200).json({
      day: tripDay.dayNumber,
      date: tripDay.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }),
      location: tripDay.trip.destination.name,
      description: `Exploring the gems of ${tripDay.trip.destination.name}.`,
      spots
    });

  } catch (error) {
    logger.error('getDayGuide error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

async function getTodayTimeline(req, res) {
  try {
    const { id } = req.params; // Optional tripId
    const userId = req.user.userId;
    const now = new Date();
    
    // Normalize to start of today in local time for comparison
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);

    let activeDay = null;

    if (id) {
        // If specific tripId provided
        activeDay = await prisma.tripDay.findFirst({
            where: {
                tripId: id,
                date: { gte: today, lt: tomorrow }
            },
            include: {
                trip: { include: { destination: { select: { name: true } } } },
                itineraryItems: {
                    orderBy: { orderIndex: 'asc' },
                    include: {
                        travelSpot: { select: { id: true, name: true, latitude: true, longitude: true, description: true, imageUrl: true } },
                        activity: { select: { id: true, name: true, description: true, imageUrl: true } },
                    },
                }
            }
        });
    } else {
        // Find any active trip for this user that has a TripDay for today
        activeDay = await prisma.tripDay.findFirst({
            where: {
                trip: { userId },
                date: { gte: today, lt: tomorrow }
            },
            orderBy: { trip: { startDate: 'desc' } },
            include: {
                trip: { include: { destination: { select: { name: true } } } },
                itineraryItems: {
                    orderBy: { orderIndex: 'asc' },
                    include: {
                        travelSpot: { select: { id: true, name: true, latitude: true, longitude: true, description: true, imageUrl: true } },
                        activity: { select: { id: true, name: true, description: true, imageUrl: true } },
                    },
                }
            }
        });
    }

    if (!activeDay) {
        // If no day for today, check if there's at least an active trip to return basic info
        const activeTrip = id ? await prisma.trip.findUnique({ where: { id }, include: { destination: true } }) : null;
        
        return res.status(200).json({ 
          message: 'No activities scheduled for today.', 
          trip: activeTrip ? { id: activeTrip.id, title: activeTrip.title, destination: activeTrip.destination.name } : null,
          day: null,
          timeline: [],
          upcoming: []
        });
    }

    if (activeDay.trip.userId !== userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    // 3. Category into timeline and upcoming
    const currentTimeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    
    const timeline = activeDay.itineraryItems.map(item => ({
        id: item.id,
        time: item.startTime,
        endTime: item.endTime,
        title: item.travelSpot?.name || item.activity?.name || 'Unknown Activity',
        description: item.travelSpot?.description || item.activity?.description || item.notes,
        image: item.travelSpot?.imageUrl || item.activity?.imageUrl,
        type: item.travelSpotId ? 'spot' : 'activity',
        isUpcoming: (item.startTime || '00:00') > currentTimeStr
    }));

    const upcoming = timeline.filter(item => item.isUpcoming);

    return res.status(200).json({
      trip: { id: activeDay.trip.id, title: activeDay.trip.title, destination: activeDay.trip.destination.name },
      day: {
          id: activeDay.id,
          number: activeDay.dayNumber,
          date: activeDay.date
      },
      timeline,
      upcoming
    });

  } catch (error) {
    logger.error('getTodayTimeline error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

async function generateDaySlotsController(req, res) {
  try {
    const { dayId } = req.params;

    if (!dayId) {
      return res.status(400).json({ error: 'Missing dayId parameter.' });
    }

    const lockCheck = await isItineraryLocked({ dayId });
    if (lockCheck.locked) {
      return res.status(400).json({ error: lockCheck.reason });
    }

    const slots = await generateDaySlots(dayId);

    return res.status(200).json({
      message: 'Day slots generated successfully.',
      slots,
    });
  } catch (error) {
    logger.error('generateDaySlotsController error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

async function addSpotBlockController(req, res) {
  try {
    const { slot_id, spot_id, day_id, slot_type } = req.body;

    if (!spot_id || (!slot_id && (!day_id || !slot_type))) {
      return res.status(400).json({ 
        error: 'Missing required parameters. Provide spot_id and either slot_id OR (day_id and slot_type).' 
      });
    }

    const lockCheck = await isItineraryLocked({ dayId: day_id, slotId: slot_id });
    if (lockCheck.locked) {
      return res.status(400).json({ error: lockCheck.reason });
    }

    const updatedSlot = await addSpotBlock(slot_id, spot_id, day_id, slot_type);

    return res.status(200).json({
      message: 'Spot block added successfully.',
      slot: updatedSlot,
    });
  } catch (error) {
    logger.error('addSpotBlockController error:', {
      message: error.message,
      stack: error.stack,
      slot_id: req.body.slot_id,
      spot_id: req.body.spot_id
    });
    return res.status(500).json({ 
      error: 'Failed to add spot to itinerary',
      message: error.message,
      details: error.meta || error.code || null
    });
  }
}

async function recalculateDayRoutesController(req, res) {
  try {
    const { dayId } = req.params;

    if (!dayId) {
      return res.status(400).json({ error: 'Missing dayId parameter.' });
    }

    const lockCheck = await isItineraryLocked({ dayId });
    if (lockCheck.locked) {
      return res.status(400).json({ error: lockCheck.reason });
    }

    const report = await recalculateDayRoutes(dayId);

    return res.status(200).json({
      message: 'Day routes and timing recalculated successfully.',
      report,
    });
  } catch (error) {
    logger.error('recalculateDayRoutesController error:', error);
    return res.status(500).json({ error: error.message || 'Internal server error.' });
  }
}

async function getDayBalance(req, res) {
  try {
    const { dayId } = req.params;

    if (!dayId) {
      return res.status(400).json({ error: 'Missing dayId parameter.' });
    }

    const day = await prisma.itineraryDay.findUnique({
      where: { id: dayId },
      include: {
        newSlots: {
          include: {
            blocks: true
          }
        }
      }
    });

    if (!day) return res.status(404).json({ error: 'Day not found.' });

    let total_travel_minutes = 0;
    let total_activity_minutes = 0;

    day.newSlots.forEach(slot => {
      slot.blocks.forEach(block => {
        if (block.blockType === 'TRAVEL') {
          total_travel_minutes += block.travelTimeMinutes || 0;
        } else if (block.blockType !== 'FREE_TIME') {
          total_activity_minutes += block.duration || 0;
        }
      });
    });

    const total_active_minutes = total_travel_minutes + total_activity_minutes;
    let intensity = 'Relaxed';
    if (total_active_minutes > 540) {
      intensity = 'Packed';
    } else if (total_active_minutes >= 300) {
      intensity = 'Balanced';
    }

    return res.status(200).json({
      dayId: day.id,
      dayNumber: day.dayNumber,
      total_travel_minutes,
      total_activity_minutes,
      total_active_minutes,
      intensity
    });
  } catch (error) {
    logger.error('getDayBalance error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

async function reorderBlocks(req, res) {
  try {
    const { block_id, new_position, target_slot_id } = req.body;

    if (!block_id || new_position === undefined) {
      return res.status(400).json({ error: 'Missing block_id or new_position.' });
    }

    const lockCheck = await isItineraryLocked({ blockId: block_id, slotId: target_slot_id });
    if (lockCheck.locked) {
      return res.status(400).json({ error: lockCheck.reason });
    }

    const targetBlock = await prisma.block.findUnique({
      where: { id: block_id }
    });

    if (!targetBlock) return res.status(404).json({ error: 'Block not found.' });

    const oldPosition = targetBlock.orderIndex;
    const newPosition = parseInt(new_position);
    const oldSlotId = targetBlock.slotId;
    const newSlotId = target_slot_id || oldSlotId;

    await prisma.$transaction(async (tx) => {
      if (oldSlotId === newSlotId) {
        // Within same slot
        if (oldPosition === newPosition) return;

        if (newPosition < oldPosition) {
          await tx.block.updateMany({
            where: {
              slotId: oldSlotId,
              orderIndex: { gte: newPosition, lt: oldPosition }
            },
            data: { orderIndex: { increment: 1 } }
          });
        } else {
          await tx.block.updateMany({
            where: {
              slotId: oldSlotId,
              orderIndex: { lte: newPosition, gt: oldPosition }
            },
            data: { orderIndex: { decrement: 1 } }
          });
        }
      } else {
        // Cross-slot move
        // 1. Shift blocks up in old slot
        await tx.block.updateMany({
          where: {
            slotId: oldSlotId,
            orderIndex: { gt: oldPosition }
          },
          data: { orderIndex: { decrement: 1 } }
        });

        // 2. Shift blocks down in new slot
        await tx.block.updateMany({
          where: {
            slotId: newSlotId,
            orderIndex: { gte: newPosition }
          },
          data: { orderIndex: { increment: 1 } }
        });

        // 3. Update block's slot
        await tx.block.update({
          where: { id: block_id },
          data: { slotId: newSlotId }
        });
      }

      // Finally, set the target block to the new position
      await tx.block.update({
        where: { id: block_id },
        data: { orderIndex: newPosition }
      });
    });

    // Recalculate routes for the day (using the dayId from one of the slots)
    const slot = await prisma.slot.findUnique({ where: { id: newSlotId } });
    if (slot) {
      await recalculateDayRoutes(slot.dayId);
    }

    return res.status(200).json({
      message: 'Blocks reordered successfully.'
    });
  } catch (error) {
    logger.error('reorderBlocks error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

async function removeBlockController(req, res) {
  try {
    const { id } = req.params;
    if (!id) return res.status(400).json({ error: 'Missing block id.' });

    const lockCheck = await isItineraryLocked({ blockId: id });
    if (lockCheck.locked) {
      return res.status(400).json({ error: lockCheck.reason });
    }

    await removeBlock(id);
    return res.status(200).json({ message: 'Block removed successfully.' });
  } catch (error) {
    logger.error('removeBlockController error:', error);
    return res.status(500).json({ error: error.message || 'Internal server error.' });
  }
}

async function addActivityBlockController(req, res) {
  try {
    const { slotId, activityId } = req.body;
    console.log('[addActivityBlockController] Body:', req.body);
    if (!slotId || !activityId) {
      return res.status(400).json({ error: 'Missing slotId or activityId.' });
    }

    const lockCheck = await isItineraryLocked({ slotId });
    if (lockCheck.locked) {
      return res.status(400).json({ error: lockCheck.reason });
    }

    const updatedSlot = await addActivityBlock(slotId, activityId);
    
    await recalculateDayRoutes(updatedSlot.dayId);
    return res.status(200).json({
      message: 'Activity added successfully.',
      slot: updatedSlot
    });
  } catch (error) {
    logger.error('addActivityBlockController error:', { error: error.message, body: req.body });
    return res.status(500).json({ error: error.message || 'Internal server error.' });
  }
}

async function rescheduleDayFromNow(req, res) {
  try {
    const { dayId, startTime } = req.body;
    if (!dayId) return res.status(400).json({ error: 'Missing dayId.' });

    const lockCheck = await isItineraryLocked({ dayId });
    if (lockCheck.locked) {
      return res.status(400).json({ error: lockCheck.reason });
    }

    let startMinutes = 540; // 9:00 AM default
    if (startTime) {
      const [h, m] = startTime.split(':').map(Number);
      startMinutes = h * 60 + m;
    } else {
      const now = new Date();
      startMinutes = now.getHours() * 60 + now.getMinutes();
    }

    const results = await recalculateDayRoutes(dayId, startMinutes);
    return res.status(200).json({ message: 'Itinerary rescheduled.', results });
  } catch (error) {
    logger.error('rescheduleDayFromNow error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

async function getGuideAdvice(req, res) {
  try {
    const { spotId } = req.query;
    if (!spotId) return res.status(400).json({ error: 'Missing spotId.' });

    const spot = await prisma.travelSpot.findUnique({
      where: { id: spotId }
    });

    if (!spot) return res.status(404).json({ error: 'Spot not found.' });

    const data = await getVirtualGuideAdvice({
      spotName: spot.name,
      spotDescription: spot.description,
      // We could fetch travelerCount/style from a trip if tripId was provided
      travelerCount: 1, 
      travelStyle: 'Balanced'
    });

    return res.status(200).json(data);
  } catch (error) {
    logger.error('getGuideAdvice error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// Helper to check if a day or trip itinerary is locked (has passed)
async function isItineraryLocked({ dayId, slotId, blockId }) {
  try {
    let day = null;
    
    if (dayId) {
      day = await prisma.itineraryDay.findUnique({
        where: { id: dayId },
        include: { trip: true }
      });
    } else if (slotId) {
      const slot = await prisma.slot.findUnique({
        where: { id: slotId },
        include: { day: { include: { trip: true } } }
      });
      day = slot?.day;
    } else if (blockId) {
      const block = await prisma.block.findUnique({
        where: { id: blockId },
        include: { slot: { include: { day: { include: { trip: true } } } } }
      });
      day = block?.slot?.day;
    }

    if (!day || !day.trip) return { locked: false };

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const tripEnd = new Date(day.trip.endDate);
    tripEnd.setHours(0, 0, 0, 0);

    if (today > tripEnd) {
      return { locked: true, reason: 'This trip is completed ("Done & Dusted") and cannot be modified.' };
    }

    const dayDate = new Date(day.date);
    dayDate.setHours(0, 0, 0, 0);

    if (dayDate < today) {
      return { locked: true, reason: 'This itinerary day has passed and cannot be modified.' };
    }

    return { locked: false };
  } catch (err) {
    logger.error('isItineraryLocked check error:', err);
    return { locked: false };
  }
}

module.exports = {
  getTripItinerary,
  addItineraryItem,
  deleteItineraryItem,
  reorderItineraryItems,
  generateItinerary,
  getDayGuide,
  getTodayTimeline,
  generateDaySlotsController,
  addSpotBlockController,
  recalculateDayRoutesController,
  getDayBalance,
  reorderBlocks,
  removeBlockController,
  addActivityBlockController,
  getGuideAdvice,
  rescheduleDayFromNow,
};
