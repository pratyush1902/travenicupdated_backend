const prisma = require('../config/database');
const logger = require('../utils/logger');
const { calculateDistance } = require('../utils/clusterSpots');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');

// GET /states
async function getStates(req, res) {
  try {
    const states = await prisma.state.findMany({
      where: VTM_LIVE_CONFIG.getDemoFilter(),
      orderBy: { name: 'asc' },
      include: {
        _count: { select: { destinations: { where: VTM_LIVE_CONFIG.getDemoFilter() } } },
      },
    });

    return res.status(200).json({
      count: states.length,
      states: states.map((s) => ({
        id: s.id,
        name: s.name,
        country: s.country,
        description: s.description,
        image: s.coverImage, // Alias as 'image' as requested
        destinationCount: s._count.destinations,
      })),
    });
  } catch (error) {
    logger.error('getStates error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /destinations
async function getDestinations(req, res) {
  try {
    const { stateId } = req.query;
    const where = { ...VTM_LIVE_CONFIG.getDemoFilter(), ...(stateId ? { stateId } : {}) };

    const destinations = await prisma.destination.findMany({
      where,
      orderBy: { priorityScore: 'desc' },
      include: {
        state: { select: { id: true, name: true, code: true } },
        _count: { select: { travelSpots: { where: VTM_LIVE_CONFIG.getDemoFilter() } } },
      },
    });

    return res.status(200).json({
      count: destinations.length,
      destinations: destinations.map((d) => ({
        id: d.id,
        name: d.name,
        slug: d.slug,
        type: d.type,
        avg_days: d.avgDays, // Alias as 'avg_days' as requested
        priority_score: d.priorityScore,
        description: d.description,
        image: d.heroImage, // Alias as 'image'
        budgetInfo: d.budgetInfo,
        checklistInfo: d.checklistInfo,
        hubInfo: d.hubInfo,
        state: d.state,
        spotCount: d._count.travelSpots,
      })),
    });
  } catch (error) {
    logger.error('getDestinations error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /spots  (?destination_id=)
async function getSpots(req, res) {
  try {
    const { destination_id } = req.query;
    const where = { ...VTM_LIVE_CONFIG.getDemoFilter(), ...(destination_id ? { destinationId: destination_id } : {}) };

    const spots = await prisma.travelSpot.findMany({
      where,
      orderBy: { priorityScore: 'desc' },
      include: {
        _count: { select: { activities: true } },
      },
    });

    return res.status(200).json({
      count: spots.length,
      spots: spots.map((s) => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        description: s.description,
        image: s.imageUrl, // Alias as 'image'
        latitude: s.latitude,
        longitude: s.longitude,
        visit_duration_minutes: s.visitDurationMinutes,
        recommended_visit_slot: s.recommendedVisitSlot,
        difficulty_level: s.difficultyLevel,
        tags: s.tags,
        best_months: s.bestMonths,
        travel_tips: s.travelTips,
        ai_summary: s.aiSummary,
        activityCount: s._count.activities,
      })),
    });
  } catch (error) {
    logger.error('getSpots error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /destinations/:id/spots (Legacy support / Specific destination)
async function getSpotsByDestination(req, res) {
  try {
    const { id } = req.params;

    const destination = await prisma.destination.findFirst({
      where: { id, ...VTM_LIVE_CONFIG.getDemoFilter() },
      include: {
        state: { select: { id: true, name: true } },
        travelSpots: {
          where: VTM_LIVE_CONFIG.getDemoFilter(),
          orderBy: { priorityScore: 'desc' },
          include: {
            _count: { select: { activities: true } },
          },
        },
      },
    });

    if (!destination) {
      return res.status(404).json({ error: 'Destination not found.' });
    }

    return res.status(200).json({
      destination: {
        id: destination.id,
        name: destination.name,
        description: destination.description,
        state: destination.state,
      },
      count: destination.travelSpots.length,
      spots: destination.travelSpots.map((s) => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        description: s.description,
        image: s.imageUrl,
        latitude: s.latitude,
        longitude: s.longitude,
        visit_duration_minutes: s.visitDurationMinutes,
        recommended_visit_slot: s.recommendedVisitSlot,
        difficulty_level: s.difficultyLevel,
        tags: s.tags,
        best_months: s.bestMonths,
        travel_tips: s.travelTips,
        ai_summary: s.aiSummary,
        activityCount: s._count.activities,
      })),
    });
  } catch (error) {
    logger.error('getSpotsByDestination error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /spots/:id
async function getSpotById(req, res) {
  try {
    const { id } = req.params;

    const spot = await prisma.travelSpot.findFirst({
      where: { id, ...VTM_LIVE_CONFIG.getDemoFilter() },
      include: {
        destination: { select: { name: true } },
        activities: {
          where: VTM_LIVE_CONFIG.getDemoFilter(),
          orderBy: { name: 'asc' }
        }
      }
    });

    if (!spot) {
      return res.status(404).json({ error: 'Travel spot not found.' });
    }

    // Fetch nearby spots within 10km (Bounding Box + Haversine)
    const latDelta = 0.1;
    const lngDelta = 0.1;
    const nearbySpotsData = await prisma.travelSpot.findMany({
      where: {
        id: { not: spot.id },
        latitude: {
          gte: spot.latitude - latDelta,
          lte: spot.latitude + latDelta,
        },
        longitude: {
          gte: spot.longitude - lngDelta,
          lte: spot.longitude + lngDelta,
        },
      },
      orderBy: { priorityScore: 'desc' },
      select: {
        id: true,
        name: true,
        slug: true,
        imageUrl: true,
        latitude: true,
        longitude: true,
        priorityScore: true,
      }
    });

    const nearbySpots = nearbySpotsData
      .filter(s => {
        const dist = calculateDistance(spot.latitude, spot.longitude, s.latitude, s.longitude);
        return dist <= 10;
      })
      .slice(0, 5)
      .map(s => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        image: s.imageUrl
      }));

    return res.status(200).json({
      id: spot.id,
      spot_name: spot.name,
      hero_image: spot.imageUrl,
      description: spot.description,
      latitude: spot.latitude,
      longitude: spot.longitude,
      visit_duration_minutes: spot.visitDurationMinutes,
      best_time: spot.bestMonths || spot.recommendedVisitSlot,
      opening_time: spot.openingTime,
      closing_time: spot.closingTime,
      entry_fee: spot.entryFee,
      difficulty_level: spot.difficultyLevel,
      travel_tips: spot.travelTips,
      ai_summary: spot.aiSummary,
      nearby_spots: nearbySpots,
      activities: spot.activities.map(a => ({
        id: a.id,
        title: a.name,
        description: a.description,
        price: a.price,
        duration: a.durationMinutes,
        isBookable: a.isBookable
      }))
    });
  } catch (error) {
    logger.error('getSpotById error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

function formatActivity(a) {
  return {
    id: a.id,
    title: a.name,
    description: a.description,
    pricePerPerson: a.price,
    isBookable: a.isBookable,
    durationMinutes: a.durationMinutes,
    difficulty: a.difficulty,
    imageUrl: a.imageUrl,
    travelSpot: a.travelSpot,
  };
}

// GET /activities?spotId=
async function getActivities(req, res) {
  try {
    const { spotId } = req.query;
    const where = { ...VTM_LIVE_CONFIG.getDemoFilter(), ...(spotId ? { travelSpotId: spotId } : {}) };

    const activities = await prisma.activity.findMany({
      where,
      orderBy: { name: 'asc' },
      include: {
        travelSpot: { select: { id: true, name: true, slug: true } },
      },
    });

    return res.status(200).json({
      count: activities.length,
      activities: activities.map(formatActivity),
    });
  } catch (error) {
    logger.error('getActivities error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /activities/:id
async function getActivityById(req, res) {
  try {
    const { id } = req.params;

    const activity = await prisma.activity.findUnique({
      where: { id },
      include: {
        travelSpot: {
          select: {
            id: true,
            name: true,
            slug: true,
            destination: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!activity) {
      return res.status(404).json({ error: 'Activity not found.' });
    }

    return res.status(200).json({ activity: formatActivity(activity) });
  } catch (error) {
    logger.error('getActivityById error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /spots/:slug/detail
async function getSpotBySlug(req, res) {
  try {
    const { slug } = req.params;

    const spot = await prisma.travelSpot.findFirst({
      where: { slug, ...VTM_LIVE_CONFIG.getDemoFilter() },
      include: {
        destination: { select: { name: true } },
        activities: {
          where: VTM_LIVE_CONFIG.getDemoFilter(),
          orderBy: { name: 'asc' }
        }
      }
    });

    if (!spot) {
      return res.status(404).json({ error: 'Travel spot not found.' });
    }

    // Fetch nearby spots within 10km
    // To be efficient, we only fetch spots within a rough bounding box or same destination first?
    // Let's go with same destination spots + a few more if needed, or just all spots (since the dataset is small)
    const allSpots = await prisma.travelSpot.findMany({
      where: { id: { not: spot.id } },
      select: { id: true, name: true, slug: true, imageUrl: true, latitude: true, longitude: true, priorityScore: true }
    });

    const nearbySpots = allSpots
      .filter(s => {
        const dist = calculateDistance(spot.latitude, spot.longitude, s.latitude, s.longitude);
        return dist <= 10;
      })
      .sort((a, b) => b.priorityScore - a.priorityScore)
      .slice(0, 5) // Limit to 5 nearby spots
      .map(s => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        image: s.imageUrl
      }));

    return res.status(200).json({
      spot_name: spot.name,
      hero_image: spot.imageUrl,
      description: spot.description,
      latitude: spot.latitude,
      longitude: spot.longitude,
      visit_duration_minutes: spot.visitDurationMinutes,
      best_time: spot.bestMonths || spot.recommendedVisitSlot,
      opening_time: spot.openingTime,
      closing_time: spot.closingTime,
      entry_fee: spot.entryFee,
      difficulty_level: spot.difficultyLevel,
      travel_tips: spot.travelTips,
      ai_summary: spot.aiSummary,
      nearby_spots: nearbySpots,
      activities: spot.activities.map(a => ({
        id: a.id,
        title: a.name,
        description: a.description,
        price: a.price,
        duration: a.durationMinutes,
        isBookable: a.isBookable
      }))
    });
  } catch (error) {
    logger.error('getSpotBySlug error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /spots/:id/nearby
async function getNearbySpots(req, res) {
  try {
    const { id } = req.params;

    const spot = await prisma.travelSpot.findFirst({
      where: { id, ...VTM_LIVE_CONFIG.getDemoFilter() },
    });

    if (!spot) {
      return res.status(404).json({ error: 'Travel spot not found.' });
    }

    // Bounding Box Optimization (+/- 0.1 deg is ~11.1km)
    const latDelta = 0.1;
    const lngDelta = 0.1;

    const nearbySpots = await prisma.travelSpot.findMany({
      where: {
        id: { not: spot.id },
        ...VTM_LIVE_CONFIG.getDemoFilter(),
        latitude: {
          gte: spot.latitude - latDelta,
          lte: spot.latitude + latDelta,
        },
        longitude: {
          gte: spot.longitude - lngDelta,
          lte: spot.longitude + lngDelta,
        },
      },
      orderBy: { priorityScore: 'desc' },
      select: {
        id: true,
        name: true,
        slug: true,
        imageUrl: true,
        latitude: true,
        longitude: true,
        priorityScore: true,
      }
    });

    // Precise Haversine Filter
    const response = nearbySpots
      .filter(s => {
        const dist = calculateDistance(spot.latitude, spot.longitude, s.latitude, s.longitude);
        return dist <= 10;
      })
      .slice(0, 5) // Limit to 5
      .map(s => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        image: s.imageUrl,
        priority_score: s.priorityScore
      }));

    return res.status(200).json({
      count: response.length,
      spots: response
    });
  } catch (error) {
    logger.error('getNearbySpots error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /spots/nearby-coords?lat=&lng=&radius=&tripId=
async function getNearbySpotsByCoords(req, res) {
  try {
    const { lat, lng, radius = 10, tripId } = req.query;

    if (!lat || !lng) {
      return res.status(400).json({ error: 'Missing lat or lng parameters.' });
    }

    const latitude = parseFloat(lat);
    const longitude = parseFloat(lng);
    const searchRadius = parseFloat(radius);

    if (isNaN(latitude) || isNaN(longitude)) {
      return res.status(400).json({ error: 'Invalid coordinates.' });
    }

    // 1. Identify spots to exclude if tripId is provided
    let excludedSpotIds = [];
    if (tripId) {
      const tripItems = await prisma.itineraryItem.findMany({
        where: { tripDay: { tripId } },
        select: { travelSpotId: true }
      });

      const tripBlocks = await prisma.block.findMany({
        where: { slot: { day: { tripId } } },
        select: { spotId: true }
      });

      excludedSpotIds = [
        ...new Set([
          ...tripItems.map(i => i.travelSpotId).filter(Boolean),
          ...tripBlocks.map(b => b.spotId).filter(Boolean)
        ])
      ];
    }

    // 2. Bounding Box Optimization (+/- 0.1 deg is ~11.1km)
    // Roughly 0.01 degree per km for simplified bounding box
    const degPerKm = 0.01;
    const delta = searchRadius * degPerKm;

    const nearbySpots = await prisma.travelSpot.findMany({
      where: {
        id: { notIn: excludedSpotIds },
        ...VTM_LIVE_CONFIG.getDemoFilter(),
        latitude: {
          gte: latitude - delta,
          lte: latitude + delta,
        },
        longitude: {
          gte: longitude - delta,
          lte: longitude + delta,
        },
      },
      orderBy: { priorityScore: 'desc' },
      select: {
        id: true,
        name: true,
        slug: true,
        imageUrl: true,
        latitude: true,
        longitude: true,
        priorityScore: true,
        type: true,
        description: true
      }
    });

    // 3. Precise Haversine Filter
    const response = nearbySpots
      .filter(s => {
        const dist = calculateDistance(latitude, longitude, s.latitude, s.longitude);
        return dist <= searchRadius;
      })
      .map(s => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        image: s.imageUrl,
        latitude: s.latitude,
        longitude: s.longitude,
        type: s.type,
        description: s.description,
        distance: calculateDistance(latitude, longitude, s.latitude, s.longitude),
        priority_score: s.priorityScore
      }))
      .sort((a, b) => a.distance - b.distance);

    return res.status(200).json({
      count: response.length,
      spots: response
    });
  } catch (error) {
    logger.error('getNearbySpotsByCoords error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = {
  getStates,
  getDestinations,
  getSpotsByDestination,
  getSpots,
  getSpotById,
  getActivities,
  getActivityById,
  getSpotBySlug,
  getNearbySpots,
  getNearbySpotsByCoords,
};
