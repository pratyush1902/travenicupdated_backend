const prisma = require('../config/database');
const logger = require('../utils/logger');
const { createTripSchema } = require('../utils/validators');
const { generateSmartItinerary } = require('../services/itineraryGenerator');
const { haversineDistance } = require('../utils/dist');
const jwt = require('jsonwebtoken');

// POST /trips — create trip + auto-generate trip_days
async function createTrip(req, res) {
  try {
    const body = { ...req.body };
    if (body.type && !body.travel_type) body.travel_type = body.type;
    if (body.style && !body.travel_style) body.travel_style = body.style;

    const parsed = createTripSchema.safeParse(body);
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors;
      const errorMsg = Object.entries(fieldErrors)
        .map(([field, msgs]) => `${field}: ${msgs.join(', ')}`)
        .join('; ');
      return res.status(400).json({ error: `Validation failed: ${errorMsg}`, details: fieldErrors });
    }

    const { title: customTitle, state_id, destination_id, destination_ids, start_date, end_date, traveler_count, travel_style, travel_type, start_details, end_details } = parsed.data;
    
    // Support legacy destination_id and new destination_ids array
    const destinationsToConnect = destination_ids || (destination_id ? [destination_id] : []);
    
    if (destinationsToConnect.length === 0) {
      return res.status(400).json({ error: 'At least one destination is required.' });
    }

    const primaryDestinationId = destinationsToConnect[0];

    // Check subscription limits
    const user = await prisma.user.findUnique({ where: { id: req.user.userId } });
    if (!user) return res.status(401).json({ error: 'User not found.' });

    const extraSlots = user.extraItinerarySlots || 0;
    const allowedTrips = user.plan === 'PRO' ? 9999 : (1 + extraSlots);
    
    const totalTripCount = await prisma.trip.count({
      where: { userId: req.user.userId }
    });

    if (totalTripCount >= allowedTrips) {
      return res.status(403).json({ 
        error: 'Itinerary limit reached.', 
        message: `You have used your limit of ${allowedTrips} itinerary. Upgrade to Pro for unlimited journeys or buy an extra slot!`,
        limitReached: true,
        currentPlan: user.plan,
        allowedTrips
      });
    }

    // Verify primary destination exists
    const destination = await prisma.destination.findUnique({
      where: { id: primaryDestinationId },
      include: { state: { select: { name: true } } },
    });
    if (!destination) {
      return res.status(404).json({ error: 'Primary destination not found.' });
    }

    const startDate = new Date(start_date);
    const endDate = new Date(end_date);

    // Calculate number of days (inclusive)
    const diffTime = endDate.getTime() - startDate.getTime();
    const totalDays = Math.floor(diffTime / (1000 * 60 * 60 * 24)) + 1;

    if (totalDays < 1) {
      return res.status(400).json({ error: 'end_date must be on or after start_date.' });
    }

    // Auto-generate title if not provided
    const title = customTitle || `${destination.name} Trip (${totalDays} days)`;

    // Create trip + trip_days + trip_destinations in a transaction
    const trip = await prisma.$transaction(async (tx) => {
      const newTrip = await tx.trip.create({
        data: {
          title,
          startDate,
          endDate,
          travelerCount: traveler_count || 1,
          travelStyle: travel_style || 'Balanced',
          travelType: Array.isArray(travel_type) ? travel_type.join(', ') : (travel_type || 'Adventure'),
          userId: req.user.userId,
          stateId: state_id || destination.stateId,
          destinationId: primaryDestinationId,
          destinations: {
            create: destinationsToConnect.map((id, index) => ({
              destinationId: id,
              orderIndex: index
            }))
          },
          startDetails: start_details ? {
            create: {
              mode: start_details.mode,
              fromLocation: start_details.from_location,
              toLocation: start_details.to_location,
              arrivalTime: new Date(start_details.arrival_time),
              departureTime: start_details.departure_time ? new Date(start_details.departure_time) : null,
              notes: start_details.notes
            }
          } : undefined,
          endDetails: end_details ? {
            create: {
              mode: end_details.mode,
              fromLocation: end_details.from_location,
              toLocation: end_details.to_location,
              departureTime: new Date(end_details.departure_time),
              arrivalTime: end_details.arrival_time ? new Date(end_details.arrival_time) : null,
              notes: end_details.notes
            }
          } : undefined
        },
      });

      // Generate trip_days
      const tripDaysData = [];
      for (let i = 0; i < totalDays; i++) {
        const dayDate = new Date(startDate);
        dayDate.setDate(dayDate.getDate() + i);
        tripDaysData.push({
          dayNumber: i + 1,
          date: dayDate,
          tripId: newTrip.id,
        });
      }

      await tx.tripDay.createMany({ data: tripDaysData });

      // Fetch the complete trip with days and destinations
      return tx.trip.findUnique({
        where: { id: newTrip.id },
        include: {
          state: { select: { id: true, name: true } },
          destination: { select: { id: true, name: true } },
          destinations: { 
            include: { destination: { select: { id: true, name: true } } },
            orderBy: { orderIndex: 'asc' }
          },
          tripDays: { orderBy: { dayNumber: 'asc' } },
          startDetails: true,
        endDetails: true,
        },
      });
    });

    // Auto-generate the internal smart itinerary right away
    try {
      await generateSmartItinerary(trip.id);
      logger.info(`Auto-generated smart itinerary for trip: ${trip.id}`);
    } catch (itineraryErr) {
      logger.error(`Failed to auto-generate itinerary for trip ${trip.id}:`, itineraryErr);
    }

    logger.info(`Trip created: ${trip.title} (${trip.id}) by user ${req.user.userId}`);

    return res.status(201).json({
      message: 'Trip created successfully.',
      trip: formatTripResponse(trip),
    });
  } catch (error) {
    logger.error('createTrip error:', error);
    return res.status(500).json({ error: 'Internal server error.', message: error.message });
  }
}

// GET /trips — list all trips for authenticated user
async function getTrips(req, res) {
  try {
    const trips = await prisma.trip.findMany({
      where: { 
        OR: [
          { userId: req.user.userId },
          { members: { some: { userId: req.user.userId } } }
        ]
      },
      orderBy: { createdAt: 'desc' },
      include: {
        destination: { select: { id: true, name: true } },
        destinations: { 
          include: { destination: { select: { id: true, name: true } } } 
        },
        _count: { select: { tripDays: true } },
        members: { include: { user: { select: { id: true, fullName: true, avatarUrl: true } } } },
      },
    });

    // Automatically complete trips if past
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const updatedTrips = await Promise.all(
      trips.map(async (t) => {
        const tripEnd = new Date(t.endDate);
        tripEnd.setHours(0, 0, 0, 0);
        if (t.status !== 'COMPLETED' && t.status !== 'CANCELLED' && today > tripEnd) {
          try {
            await prisma.trip.update({
              where: { id: t.id },
              data: { status: 'COMPLETED' }
            });
            t.status = 'COMPLETED';
          } catch (e) {
            logger.error(`Failed to auto-complete trip in list ${t.id}:`, e);
          }
        }
        return t;
      })
    );

    return res.status(200).json({
      count: updatedTrips.length,
      trips: updatedTrips.map((t) => ({
        id: t.id,
        title: t.title,
        startDate: t.startDate,
        endDate: t.endDate,
        travelerCount: t.travelerCount,
        status: t.status,
        destination: t.destination,
        members: t.members,
        totalDays: t._count.tripDays,
        createdAt: t.createdAt,
      })),
    });
  } catch (error) {
    logger.error('getTrips error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /trips/active — get current active trip (ONGOING status)
async function getActiveTrip(req, res) {
  try {
    console.log('getActiveTrip for user:', req.user.userId);
    const allTrips = await prisma.trip.findMany({ where: { userId: req.user.userId } });
    const statuses = allTrips.map(t => ({ id: t.id, status: t.status }));
    console.log('All trip statuses:', statuses);
    // Write to a temporary file for the agent to see
    require('fs').writeFileSync('d:/TravenicV1/trip_debug.json', JSON.stringify(statuses, null, 2));

    const trip = await prisma.trip.findFirst({
      where: { 
        OR: [
          { userId: req.user.userId },
          { members: { some: { userId: req.user.userId } } }
        ],
        status: 'ONGOING'
      },
      orderBy: { startDate: 'desc' },
      include: {
        destination: { select: { id: true, name: true } },
        destinations: { 
          include: { destination: { select: { id: true, name: true } } } 
        },
        _count: { select: { tripDays: true } },
        startDetails: true,
        endDetails: true,
        itineraryDays: {
          orderBy: { dayNumber: 'asc' }
        },
        members: { include: { user: { select: { id: true, fullName: true, avatarUrl: true } } } },
      },
    });

    if (!trip) {
      return res.status(404).json({ error: 'No active trip found.' });
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tripEnd = new Date(trip.endDate);
    tripEnd.setHours(0, 0, 0, 0);

    if (today > tripEnd) {
      // Auto complete the trip
      try {
        await prisma.trip.update({
          where: { id: trip.id },
          data: { status: 'COMPLETED' }
        });
        logger.info(`Automatically completed active trip: ${trip.id}`);
      } catch (err) {
        logger.error(`Failed to auto-complete active trip ${trip.id}:`, err);
      }
      return res.status(404).json({ error: 'No active trip found.' });
    }

    return res.status(200).json({
      trip: {
        id: trip.id,
        title: trip.title,
        startDate: trip.startDate,
        endDate: trip.endDate,
        travelerCount: trip.travelerCount,
        status: trip.status,
        destination: trip.destination,
        destinations: trip.destinations,
        members: trip.members,
        itineraryDays: trip.itineraryDays,
        startDetails: trip.startDetails,
        endDetails: trip.endDetails,
        totalDays: trip._count.tripDays,
        createdAt: trip.createdAt,
      }
    });
  } catch (error) {
    logger.error('getActiveTrip error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /trips/:id — single trip with full details
async function getTripById(req, res) {
  try {
    const { id } = req.params;

    const trip = await prisma.trip.findUnique({
      where: { id },
      include: {
        state: { select: { id: true, name: true } },
        destination: { select: { id: true, name: true, heroImage: true } },
        destinations: {
          include: { 
            destination: { 
              select: { 
                id: true, 
                name: true, 
                description: true, 
                heroImage: true,
                travelSpots: {
                  select: { id: true, name: true, latitude: true, longitude: true, imageUrl: true }
                }
              } 
            } 
          },
          orderBy: { orderIndex: 'asc' }
        },
        tripDays: {
          orderBy: { dayNumber: 'asc' },
          include: {
            itineraryItems: {
              orderBy: { orderIndex: 'asc' },
              include: {
                travelSpot: {
                  select: { id: true, name: true, latitude: true, longitude: true, imageUrl: true, type: true }
                },
                activity: true,
              },
            },
          },
        },
        itineraryDays: {
          orderBy: { dayNumber: 'asc' },
          include: {
            destination: { select: { id: true, name: true } }
          }
        },
        startDetails: true,
        endDetails: true,
        members: { include: { user: { select: { id: true, fullName: true, avatarUrl: true } } } },
      },
    });

    if (!trip) {
      return res.status(404).json({ error: 'Trip not found.' });
    }

    // Automatically complete trip if past
    await checkAndUpdateTripCompletion(trip);

    // Only the trip owner or a member can view it
    const isMember = trip.members.some(m => m.userId === req.user.userId);
    if (trip.userId !== req.user.userId && !isMember && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    return res.status(200).json({
      trip: formatTripResponse(trip),
    });
  } catch (error) {
    logger.error('getTripById error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// PATCH /trips/:id/status — update trip status
async function updateTripStatus(req, res) {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({ error: 'Status is required.' });
    }

    const trip = await prisma.trip.findUnique({ where: { id } });

    if (!trip) {
      return res.status(404).json({ error: 'Trip not found.' });
    }

    if (trip.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    const updatedTrip = await prisma.trip.update({
      where: { id },
      data: { status },
      include: {
        destination: { select: { id: true, name: true } },
        destinations: { 
          include: { destination: { select: { id: true, name: true } } } 
        },
        startDetails: true,
        endDetails: true,
      }
    });

    logger.info(`Trip status updated: ${updatedTrip.id} to ${status}`);

    return res.status(200).json({
      message: 'Trip status updated successfully.',
      trip: formatTripResponse(updatedTrip),
    });
  } catch (error) {
    logger.error('updateTripStatus error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /trips/:id/generate-itinerary
async function generateItinerary(req, res) {
  try {
    const { id } = req.params;
    
    // Check if trip exists and belongs to user
    const trip = await prisma.trip.findUnique({ where: { id } });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tripEnd = new Date(trip.endDate);
    tripEnd.setHours(0, 0, 0, 0);
    if (today > tripEnd) {
      return res.status(400).json({ error: 'This trip is completed ("Done & Dusted") and cannot be modified.' });
    }

    const result = await generateSmartItinerary(id);

    return res.status(200).json({
      message: 'Itinerary generated successfully.',
      itinerary: result
    });
  } catch (error) {
    logger.error('generateItinerary error:', error);
    return res.status(500).json({ error: error.message || 'Internal server error.' });
  }
}

// GET /trips/:tripId/days/:dayId
async function getDayTimeline(req, res) {
  try {
    const { id: tripId, dayId } = req.params;

    const dayNumber = parseInt(dayId);
    const queryWhere = (dayId.length > 5) ? { id: dayId } : { tripId, dayNumber };

    const bookings = await prisma.booking.findMany({
      where: { tripId, type: 'ACTIVITY' }
    });
    const bookedActivityIds = bookings
      .filter(b => ['PAID', 'CONFIRMED', 'COMPLETED', 'ACCEPTED'].includes(b.status))
      .map(b => b.activityId)
      .filter(Boolean);

    let day = await prisma.itineraryDay.findFirst({
      where: queryWhere,
      include: {
        newSlots: {
          orderBy: { position: 'asc' },
          include: {
            blocks: {
              orderBy: { orderIndex: 'asc' },
              include: {
                spot: {
                  select: {
                    id: true,
                    name: true,
                    slug: true,
                    imageUrl: true,
                    visitDurationMinutes: true,
                    latitude: true,
                    longitude: true,
                    description: true,
                    activities: {
                      where: { isBookable: true },
                      take: 5
                    }
                  }
                },
                fromSpot: {
                  select: {
                    destination: { select: { name: true } }
                  }
                },
                toSpot: {
                  select: {
                    destination: { select: { name: true } }
                  }
                }
              }
            }
          }
        },
        slots: {
          orderBy: { startTime: 'asc' },
          include: {
            spots: {
              orderBy: { visitOrder: 'asc' },
              include: {
                spot: {
                  select: {
                    id: true,
                    name: true,
                    slug: true,
                    imageUrl: true,
                    visitDurationMinutes: true,
                    latitude: true,
                    longitude: true,
                    description: true,
                    activities: {
                      where: { isBookable: true },
                      take: 5
                    }
                  }
                },
                route: true
              }
            }
          }
        }
      }
    });

    if (!day) {
      // Fallback: Check if dayId refers to a tripDay (legacy model)
      const tripDay = await prisma.tripDay.findFirst({
        where: queryWhere,
        include: {
          itineraryItems: {
            orderBy: { orderIndex: 'asc' },
            include: {
              travelSpot: {
                include: { activities: true }
              }
            }
          }
        }
      });

      if (!tripDay) return res.status(404).json({ 
        error: 'Day not found.', 
        debug: { tripId, dayId, queryWhere, dayNumber } 
      });
      if (tripDay.tripId !== tripId) return res.status(400).json({ error: 'Day does not belong to this trip.' });

      // Synthesize a day timeline from itineraryItems
      const slotsMap = {
        MORNING: { start: '09:00', end: '12:00', blocks: [] },
        AFTERNOON: { start: '13:00', end: '17:00', blocks: [] },
        EVENING: { start: '18:00', end: '22:00', blocks: [] }
      };

      tripDay.itineraryItems.forEach(item => {
        const startHour = parseInt(item.startTime?.split(':')[0] || '9');
        let slotType = 'MORNING';
        if (startHour >= 12 && startHour < 17) slotType = 'AFTERNOON';
        else if (startHour >= 17) slotType = 'EVENING';

        slotsMap[slotType].blocks.push({
          id: item.id,
          block_type: 'SPOT',
          spot_id: item.travelSpot?.id,
          name: item.travelSpot?.name || 'Activity',
          image: item.travelSpot?.imageUrl || 'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?w=500&q=70',
          visit_duration: item.travelSpot?.visitDurationMinutes || 120,
          latitude: item.travelSpot?.latitude || 0,
          longitude: item.travelSpot?.longitude || 0,
          slug: item.travelSpot?.slug,
          startTime: item.startTime,
          endTime: item.endTime,
          description: item.notes,
          orderIndex: item.orderIndex,
          activities: item.travelSpot?.activities?.map(act => ({
            ...act,
            isBooked: bookedActivityIds.includes(act.id),
            bookingStatus: bookings.find(b => b.activityId === act.id)?.status || null
          }))
        });
      });

      return res.status(200).json({
        id: tripDay.id,
        day_number: tripDay.dayNumber,
        date: tripDay.date,
        combined_polyline: [],
        slots: Object.entries(slotsMap).map(([type, data]) => ({
          id: data.id || null, // Best effort for legacy
          slot_type: type,
          start_time: data.start,
          end_time: data.end,
          blocks: data.blocks,
          spots: [] // compatibility
        }))
      });
    }

    if (day.tripId !== tripId) return res.status(400).json({ error: 'Day does not belong to this trip.' });

    // Handle Modern Slots/Blocks if they exist
    if (day.newSlots && day.newSlots.length > 0) {
      const slots = day.newSlots.map(slot => ({
        id: slot.id,
        slot_type: slot.slotType,
        start_time: slot.startTime,
        end_time: slot.endTime,
        blocks: slot.blocks.map(block => ({
          id: block.id,
          block_type: block.blockType,
          spot_id: block.spotId,
          name: block.title,
          image: block.spot?.imageUrl || 'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?w=800&q=80',
          visit_duration: block.duration,
          startTime: block.startTime,
          endTime: block.endTime,
          description: block.description,
          orderIndex: block.orderIndex,
          latitude: block.spot?.latitude || 0,
          longitude: block.spot?.longitude || 0,
          slug: block.spot?.slug,
          // Travel specific
          distance_km: block.distanceKm,
          travel_time_minutes: block.travelTimeMinutes,
          geometry: block.metadata?.geometry,
          travel_type: block.travelType,
          from: block.fromSpot?.destination?.name,
          to: block.toSpot?.destination?.name,
          activities: block.spot?.activities?.map(act => ({
            ...act,
            isBooked: bookedActivityIds.includes(act.id),
            bookingStatus: bookings.find(b => b.activityId === act.id)?.status || null
          }))
        })),
        spots: [] // backwards compatibility for frontend loops that haven't updated yet
      }));

      const polylines = day.newSlots.flatMap(s => s.blocks.map(b => b.metadata?.geometry)).filter(Boolean);

      return res.status(200).json({
        id: day.id,
        day_number: day.dayNumber,
        date: day.date,
        combined_polyline: polylines,
        slots
      });
    }

    // Fallback to old structured slots/spots
    const routeService = require('../services/routeService');
    const itinerarySpots = day.slots.flatMap(slot => slot.spots);
    const combinedPolyline = routeService.combineDayPolylines(itinerarySpots);

    // Format response
    const response = {
      day_number: day.dayNumber,
      date: day.date,
      combined_polyline: combinedPolyline,
      slots: day.slots.map(slot => ({
        id: slot.id,
        slot_type: slot.slotType,
        start_time: slot.startTime,
        end_time: slot.endTime,
        blocks: slot.spots.map((is, idx) => ({
          id: is.id,
          block_type: 'SPOT',
          spot_id: is.spot.id,
          name: is.spot.name,
          image: is.spot.imageUrl,
          visit_duration: is.spot.visitDurationMinutes,
          startTime: is.startTime,
          endTime: is.endTime,
          description: is.spot.description,
          orderIndex: idx,
          latitude: is.spot.latitude,
          longitude: is.spot.longitude,
          slug: is.spot.slug,
          distance_km: is.travelKmFromPrevious,
          travel_time_minutes: is.travelMinutesFromPrevious,
          geometry: is.route?.geometry,
          activities: is.spot?.activities?.map(act => ({
            ...act,
            isBooked: bookedActivityIds.includes(act.id),
            bookingStatus: bookings.find(b => b.activityId === act.id)?.status || null
          }))
        })),
        spots: slot.spots.map(is => ({
          spot_id: is.spot.id,
          name: is.spot.name,
          image: is.spot.imageUrl,
          visit_duration: is.spot.visitDurationMinutes,
          travel_time_from_previous: is.travelMinutesFromPrevious,
          latitude: is.spot.latitude,
          longitude: is.spot.longitude,
          geometry: is.route?.geometry || null
        }))
      }))
    };

    return res.status(200).json(response);
  } catch (error) {
    logger.error('getDayTimeline error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /trips/:id/days/:dayId/rebuild
async function rebuildDayTimeline(req, res) {
  try {
    const { id: tripId, dayId } = req.params;

    // 1. Fetch current spots for the day
    const day = await prisma.itineraryDay.findUnique({
      where: { id: dayId },
      include: {
        trip: true,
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

    // Lock check if trip or day is passed
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tripEnd = new Date(day.trip.endDate);
    tripEnd.setHours(0, 0, 0, 0);
    if (today > tripEnd) {
      return res.status(400).json({ error: 'This trip is completed ("Done & Dusted") and cannot be modified.' });
    }
    const dayDate = new Date(day.date);
    dayDate.setHours(0, 0, 0, 0);
    if (dayDate < today) {
      return res.status(400).json({ error: 'This itinerary day has passed and cannot be modified.' });
    }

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
    const routeService = require('../services/routeService');
    
    await prisma.$transaction(async (tx) => {
      const slotIds = day.slots.map(s => s.id);
      await tx.itinerarySpot.deleteMany({ where: { slotId: { in: slotIds } } });

      const slots = day.slots.sort((a, b) => {
        const order = { MORNING: 1, AFTERNOON: 2, EVENING: 3 };
        return order[a.slotType] - order[b.slotType];
      });

      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        const spot = reorderedSpots[i] || freeExplorationSpot;

        let travelMinutes = 0;
        let routeId = null;

        if (i > 0 && reorderedSpots[i]) {
          const prev = reorderedSpots[i - 1];
          const curr = reorderedSpots[i];
          
          try {
            const route = await routeService.getRouteBetweenSpots(prev, curr);
            if (route) {
              travelMinutes = route.travelTimeMinutes;
              routeId = route.id;
            }
          } catch (routeError) {
             const distance = haversineDistance(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
             travelMinutes = Math.round((distance / 40) * 60);
          }
        }

        await tx.itinerarySpot.create({
          data: {
            slotId: slot.id,
            spotId: spot.id,
            visitOrder: 1,
            travelMinutesFromPrevious: travelMinutes,
            routeId: routeId
          }
        });
      }
    }, {
      timeout: 20000
    });

    const updatedDay = await prisma.itineraryDay.findUnique({
      where: { id: dayId },
      include: {
        slots: {
          orderBy: { startTime: 'asc' },
          include: {
            spots: {
              include: { spot: true, route: true }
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

async function upsertTripStartDetails(req, res) {
  try {
    const { id: tripId } = req.params;
    const { start_details } = req.body;
    
    const parsed = createTripSchema.shape.start_details.safeParse(start_details);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid input", details: parsed.error.errors });
    }

    const trip = await prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tripEnd = new Date(trip.endDate);
    tripEnd.setHours(0, 0, 0, 0);
    if (today > tripEnd) {
      return res.status(400).json({ error: 'This trip is completed ("Done & Dusted") and cannot be modified.' });
    }

    const { mode, from_location, to_location, arrival_time, departure_time, notes } = parsed.data;

    const startDetails = await prisma.tripStartDetails.upsert({
      where: { tripId: tripId },
      update: {
        mode,
        fromLocation: from_location,
        toLocation: to_location,
        arrivalTime: new Date(arrival_time),
        departureTime: departure_time ? new Date(departure_time) : null,
        notes,
      },
      create: {
        tripId: tripId,
        mode,
        fromLocation: from_location,
        toLocation: to_location,
        arrivalTime: new Date(arrival_time),
        departureTime: departure_time ? new Date(departure_time) : null,
        notes,
      },
    });

    res.json({ success: true, startDetails });
  } catch (err) {
    logger.error("upsertTripStartDetails error:", err);
    res.status(500).json({ error: "Failed to update travel details." });
  }
}

async function upsertTripEndDetails(req, res) {
  try {
    const { id: tripId } = req.params;
    const { end_details } = req.body;
    
    const parsed = createTripSchema.shape.end_details.safeParse(end_details);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid input", details: parsed.error.errors });
    }

    const trip = await prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tripEnd = new Date(trip.endDate);
    tripEnd.setHours(0, 0, 0, 0);
    if (today > tripEnd) {
      return res.status(400).json({ error: 'This trip is completed ("Done & Dusted") and cannot be modified.' });
    }

    const { mode, from_location, to_location, departure_time, arrival_time, notes } = parsed.data;

    const endDetails = await prisma.tripEndDetails.upsert({
      where: { tripId: tripId },
      update: {
        mode,
        fromLocation: from_location,
        toLocation: to_location,
        departureTime: new Date(departure_time),
        arrivalTime: arrival_time ? new Date(arrival_time) : null,
        notes,
      },
      create: {
        tripId: tripId,
        mode,
        fromLocation: from_location,
        toLocation: to_location,
        departureTime: new Date(departure_time),
        arrivalTime: arrival_time ? new Date(arrival_time) : null,
        notes,
      },
    });
    res.json({ success: true, endDetails });
  } catch (err) {
    logger.error("upsertTripEndDetails error:", err);
    res.status(500).json({ error: "Failed to update return details." });
  }
}

// POST /trips/:id/invite -- Create a stateless JWT invite link
async function generateInviteLink(req, res) {
  try {
    const { id: tripId } = req.params;
    const { role = 'EDITOR' } = req.body;

    const trip = await prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.userId !== req.user.userId) return res.status(403).json({ error: 'Only the trip owner can create invites.' });

    const inviteToken = jwt.sign(
      { tripId, role, type: 'TRIP_INVITE' },
      process.env.JWT_SECRET,
      { expiresIn: '7d' } // Links expire in 7 days
    );

    const inviteUrl = `${process.env.FRONTEND_URL}/invite/${inviteToken}`;
    
    return res.status(200).json({ inviteUrl, token: inviteToken });
  } catch (error) {
    logger.error('generateInviteLink error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /trips/invite/:token/accept
async function acceptInvite(req, res) {
  try {
    const { token } = req.params;
    if (!token) return res.status(400).json({ error: 'Token is required.' });

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
      return res.status(400).json({ error: 'Invalid or expired invite link.' });
    }

    if (decoded.type !== 'TRIP_INVITE') {
      return res.status(400).json({ error: 'Invalid token type.' });
    }

    const { tripId, role } = decoded;

    const trip = await prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) return res.status(404).json({ error: 'The trip this link belongs to no longer exists.' });

    // Prevent owners from accepting their own invite
    if (trip.userId === req.user.userId) {
      return res.status(400).json({ error: 'You already own this trip!' });
    }

    // Upsert TripMember
    await prisma.tripMember.upsert({
      where: {
        tripId_userId: { tripId, userId: req.user.userId }
      },
      update: { role },
      create: { tripId, userId: req.user.userId, role }
    });

    return res.status(200).json({ message: 'Successfully joined trip.', tripId });
  } catch (error) {
    logger.error('acceptInvite error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// Helper to check and update trip completion
async function checkAndUpdateTripCompletion(trip) {
  if (!trip) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tripEnd = new Date(trip.endDate);
  tripEnd.setHours(0, 0, 0, 0);

  if (trip.status !== 'COMPLETED' && trip.status !== 'CANCELLED' && today > tripEnd) {
    try {
      await prisma.trip.update({
        where: { id: trip.id },
        data: { status: 'COMPLETED' }
      });
      trip.status = 'COMPLETED';
      logger.info(`Automatically completed trip: ${trip.id}`);
    } catch (err) {
      logger.error(`Failed to auto-complete trip ${trip.id}:`, err);
    }
  }
  return trip;
}

// Helper to format trip response
function formatTripResponse(trip) {
  return {
    id: trip.id,
    title: trip.title,
    startDate: trip.startDate,
    endDate: trip.endDate,
    travelerCount: trip.travelerCount,
    totalBudget: trip.totalBudget,
    status: trip.status,
    destination: trip.destination,
    destinations: trip.destinations || [],
    tripDays: trip.tripDays?.map((d) => ({
      id: d.id,
      dayNumber: d.dayNumber,
      date: d.date,
      itineraryItems: d.itineraryItems?.map((item) => ({
        id: item.id,
        orderIndex: item.orderIndex,
        startTime: item.startTime,
        endTime: item.endTime,
        notes: item.notes,
        travelSpot: item.travelSpot,
        activity: item.activity,
      })) || [],
    })) || [],
    itineraryDays: trip.itineraryDays || [],
    startDetails: trip.startDetails,
    endDetails: trip.endDetails,
    createdAt: trip.createdAt,
  };
}

module.exports = { 
  createTrip, 
  getTrips, 
  getTripById, 
  updateTripStatus, 
  getActiveTrip, 
  generateItinerary, 
  getDayTimeline, 
  rebuildDayTimeline, 
  upsertTripStartDetails, 
  upsertTripEndDetails,
  generateInviteLink,
  acceptInvite
};
