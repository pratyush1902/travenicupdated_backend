const prisma = require('../config/database');
const logger = require('../utils/logger');

// Haversine distance helper
const haversineDistance = (lat1, lon1, lat2, lon2) => {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

async function rebuildDayTimeline(req, res) {
  try {
    const { id: tripId, dayId } = req.params;

    // 1. Fetch current spots for the day
    const day = await prisma.itineraryDay.findUnique({
      where: { id: dayId },
      include: {
        slots: {
          include: {
            spots: {
              include: { spot: true }
            }
          }
        }
      }
    });

    if (!day) return res.status(404).json({ error: 'Day not found.' });
    if (day.tripId !== tripId) return res.status(400).json({ error: 'Day does not belong to this trip.' });

    // 2. Extract spots (filter out existing "Free Exploration" placeholders)
    const existingSpots = day.slots
      .flatMap(slot => slot.spots)
      .filter(is => is.spot.slug !== 'free-exploration')
      .map(is => is.spot);

    // 3. Ensure a global "Free Exploration" spot exists
    let freeExplorationSpot = await prisma.travelSpot.findUnique({ where: { slug: 'free-exploration' } });
    if (!freeExplorationSpot) {
      freeExplorationSpot = await prisma.travelSpot.create({
        data: {
          name: 'Free Exploration',
          slug: 'free-exploration',
          description: 'A dedicated slot for you to explore local hidden gems at your own pace.',
          latitude: day.slots[0]?.spots[0]?.spot.latitude || 0,
          longitude: day.slots[0]?.spots[0]?.spot.longitude || 0,
          destinationId: day.destinationId,
          priorityScore: 0
        }
      });
    }

    // 4. Reorder spots (Greedy Distance Optimization)
    let reorderedSpots = [];
    if (existingSpots.length > 0) {
      const remaining = [...existingSpots];
      // Start with the first available spot
      let current = remaining.shift();
      reorderedSpots.push(current);

      while (remaining.length > 0) {
        let closestIdx = 0;
        let minDistance = Infinity;

        remaining.forEach((spot, idx) => {
          const dist = haversineDistance(current.latitude, current.longitude, spot.latitude, spot.longitude);
          if (dist < minDistance) {
            minDistance = dist;
            closestIdx = idx;
          }
        });

        current = remaining.splice(closestIdx, 1)[0];
        reorderedSpots.push(current);
      }
    }

    // 5. Update slots (Transaction)
    await prisma.$transaction(async (tx) => {
      // Clear all spots from all slots of this day
      const slotIds = day.slots.map(s => s.id);
      await tx.itinerarySpot.deleteMany({ where: { slotId: { in: slotIds } } });

      const slots = day.slots.sort((a, b) => {
        const order = { MORNING: 1, AFTERNOON: 2, EVENING: 3 };
        return order[a.slotType] - order[b.slotType];
      });

      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        const spot = reorderedSpots[i] || freeExplorationSpot;

        // Calculate travel time
        let travelMinutes = 0;
        if (i > 0 && reorderedSpots[i]) {
          const prev = reorderedSpots[i - 1];
          const curr = reorderedSpots[i];
          const distance = haversineDistance(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
          travelMinutes = Math.round((distance / 40) * 60);
        }

        await tx.itinerarySpot.create({
          data: {
            slotId: slot.id,
            spotId: spot.id,
            visitOrder: 1,
            travelMinutesFromPrevious: travelMinutes
          }
        });
      }
    });

    // 6. Return updated day
    const updatedDay = await prisma.itineraryDay.findUnique({
      where: { id: dayId },
      include: {
        slots: {
          orderBy: { startTime: 'asc' },
          include: {
            spots: {
              include: { spot: true }
            }
          }
        }
      }
    });

    return res.status(200).json({
      message: 'Day timeline rebuilt successfully.',
      day: updatedDay
    });
  } catch (error) {
    logger.error('rebuildDayTimeline error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = { rebuildDayTimeline };
