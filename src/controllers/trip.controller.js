const prisma = require('../config/database');
const logger = require('../utils/logger');
const { createTripSchema } = require('../utils/validators');
const { generateSmartItinerary } = require('../services/itineraryGenerator');
const { haversineDistance } = require('../utils/dist');
const { checkTripCreation, checkTripFeatureAccess, attachPassToTrip } = require('../services/entitlement.service');
const { getStartOfToday, isTripExpired, syncExpiredTrips } = require('../utils/tripLifecycle');
const { deleteTripLocation } = require('../services/location.service');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');
const jwt = require('jsonwebtoken');

// POST /trips — create trip + auto-generate trip_days
async function createTrip(req, res) {
  try {
    const parsed = createTripSchema.safeParse(req.body);
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors;
      const errorMsg = Object.entries(fieldErrors)
        .map(([field, msgs]) => `${field}: ${msgs.join(', ')}`)
        .join('; ');
      return res.status(400).json({ error: `Validation failed: ${errorMsg}`, details: fieldErrors });
    }

    const { title: customTitle, state_id, destination_id, destination_ids, start_date, end_date, traveler_count, starting_city, travel_style, travel_type, start_details, end_details } = parsed.data;

    // Support legacy destination_id and new destination_ids array
    const destinationsToConnect = destination_ids || (destination_id ? [destination_id] : []);

    if (destinationsToConnect.length === 0) {
      return res.status(400).json({ error: 'At least one destination is required.' });
    }

    const primaryDestinationId = destinationsToConnect[0];

    const startDateCheck = new Date(start_date);
    const endDateCheck = new Date(end_date);
    const totalDaysCheck = Math.floor((endDateCheck.getTime() - startDateCheck.getTime()) / (1000 * 60 * 60 * 24)) + 1;

    // Tier gate: free tier allows 1 trip (max 5 days, single destination);
    // Single Trip Generation (₹99) adds +1 standard trip; Whole Trip Pass (₹499) unlocks all features
    const applyTripPass = Boolean(req.body?.use_trip_pass || req.body?.apply_trip_pass);
    const isCircuit = Boolean(req.body?.circuit_id || req.body?.is_circuit);
    const gate = await checkTripCreation(req.user.userId, {
      totalDays: totalDaysCheck,
      destinationCount: destinationsToConnect.length,
      isCircuit,
      applyTripPass,
    });
    if (!gate.allowed) {
      return res.status(gate.status).json(gate.body);
    }

    // Verify all selected destinations exist and belong to the same state
    const matchedDestinations = await prisma.destination.findMany({
      where: { id: { in: destinationsToConnect } },
      include: { state: { select: { id: true, name: true } } },
    });

    if (matchedDestinations.length === 0) {
      return res.status(404).json({ error: 'Selected destination(s) not found.' });
    }

    const stateIds = new Set(matchedDestinations.map((d) => d.stateId));
    if (stateIds.size > 1) {
      return res.status(400).json({
        error: 'Multiple destinations must be within the same state. Please select destinations in one state.',
      });
    }

    const destination = matchedDestinations.find((d) => d.id === primaryDestinationId) || matchedDestinations[0];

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
          startingCity: starting_city || null,
          travelStyle: travel_style || 'Balanced',
          travelType: travel_type || 'Adventure',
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

      // Consume an unattached Trip Pass when the trip needs premium entitlements
      if (gate.consumePass) {
        const pass = await attachPassToTrip(req.user.userId, newTrip.id, tx);
        if (!pass) throw new Error('Trip Pass could not be attached. Please try again.');
        logger.info(`Trip Pass ${pass.id} attached to trip ${newTrip.id}`);
      }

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
    await syncExpiredTrips({ userId: req.user.userId });

    const trips = await prisma.trip.findMany({
      where: {
        ...VTM_LIVE_CONFIG.getDemoFilter(),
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

    return res.status(200).json({
      count: trips.length,
      trips: trips.map((t) => ({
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
    await syncExpiredTrips({ userId: req.user.userId });
    const todayStart = getStartOfToday();

    const trip = await prisma.trip.findFirst({
      where: {
        ...VTM_LIVE_CONFIG.getDemoFilter(),
        OR: [
          { userId: req.user.userId },
          { members: { some: { userId: req.user.userId } } }
        ],
        status: 'ONGOING',
        endDate: { gte: todayStart },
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
        destination: { select: { id: true, name: true, heroImage: true, hubInfo: true } },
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
            destination: { select: { id: true, name: true } },
            newSlots: {
              orderBy: { position: 'asc' },
              include: {
                blocks: {
                  orderBy: { orderIndex: 'asc' },
                  include: { spot: { select: { id: true, name: true, latitude: true, longitude: true } } },
                },
              },
            },
          }
        },
        startDetails: true,
        endDetails: true,
        members: { include: { user: { select: { id: true, fullName: true, avatarUrl: true } } } },
      },
    });

    if (!trip || (trip.isDemo && !VTM_LIVE_CONFIG.isDemoModeEnabled())) {
      return res.status(404).json({ error: 'Trip not found.' });
    }

    // Only the trip owner or a member can view it, UNLESS it's a published template
    const isMember = trip.members.some(m => m.userId === req.user.userId);
    if (!trip.isTemplate && trip.userId !== req.user.userId && !isMember && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    if (trip.status === 'ONGOING' && isTripExpired(trip)) {
      await prisma.trip.update({ where: { id: trip.id }, data: { status: 'COMPLETED' } });
      trip.status = 'COMPLETED';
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

    if (!trip || (trip.isDemo && !VTM_LIVE_CONFIG.isDemoModeEnabled())) {
      return res.status(404).json({ error: 'Trip not found.' });
    }

    if (trip.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    if (String(status).toUpperCase() === 'ONGOING' && isTripExpired(trip)) {
      return res.status(400).json({
        error: 'Cannot start a trip whose end date has already passed. Please update the trip dates first.',
      });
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

    if (['COMPLETED', 'CANCELLED'].includes(String(status).toUpperCase())) {
      await deleteTripLocation(id).catch((err) =>
        logger.warn(`Failed to clear live location for ended trip ${id}: ${err.message}`)
      );
    }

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

// PATCH /trips/:id — comprehensive trip update (dates, duration, title, destinations, travelers)
async function updateTrip(req, res) {
  try {
    const { id } = req.params;
    const {
      title,
      startDate: newStartStr,
      endDate: newEndStr,
      travelerCount,
      travelStyle,
      travelType,
      startingCity,
      removeDestinationId,
    } = req.body;

    const trip = await prisma.trip.findUnique({
      where: { id },
      include: {
        destinations: { include: { destination: true }, orderBy: { orderIndex: 'asc' } },
        destination: true,
        tripDays: {
          orderBy: { dayNumber: 'asc' },
          include: { itineraryItems: { include: { activity: true } } }
        },
        itineraryDays: {
          orderBy: { dayNumber: 'asc' },
          include: { newSlots: { include: { blocks: true } } },
        },
        externalBookings: true,
        bookings: {
          include: {
            activity: {
              include: {
                travelSpot: { select: { id: true, name: true, destinationId: true } }
              }
            }
          }
        },
      },
    });

    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Only the trip owner can modify this trip.' });
    }

    const oldStartDate = new Date(trip.startDate);
    const oldEndDate = new Date(trip.endDate);
    const oldDuration = Math.max(1, Math.round((oldEndDate - oldStartDate) / 86400000) + 1);

    const newStartDate = newStartStr ? new Date(newStartStr) : oldStartDate;
    newStartDate.setHours(0, 0, 0, 0);

    const newEndDate = newEndStr ? new Date(newEndStr) : oldEndDate;
    newEndDate.setHours(0, 0, 0, 0);

    if (newEndDate < newStartDate) {
      return res.status(400).json({ error: 'End date cannot be earlier than start date.' });
    }

    const newDuration = Math.max(1, Math.round((newEndDate - newStartDate) / 86400000) + 1);
    const dateShiftDays = Math.round((newStartDate - oldStartDate) / 86400000);
    const dateForDay = (dayNum) => new Date(newStartDate.getTime() + (dayNum - 1) * 86400000);

    let truncatedSpotsCount = 0;

    const updatedTrip = await prisma.$transaction(async (tx) => {
      // 1. If duration is reduced: prune days beyond newDuration
      if (newDuration < oldDuration) {
        const truncatedDays = trip.itineraryDays.filter(d => d.dayNumber > newDuration);
        for (const td of truncatedDays) {
          for (const slot of td.newSlots || []) {
            truncatedSpotsCount += (slot.blocks || []).length;
          }
        }

        await tx.itineraryDay.deleteMany({
          where: { tripId: id, dayNumber: { gt: newDuration } }
        });
        await tx.tripDay.deleteMany({
          where: { tripId: id, dayNumber: { gt: newDuration } }
        });
      }

      // 2. If duration is increased: create missing days
      if (newDuration > oldDuration) {
        for (let d = oldDuration + 1; d <= newDuration; d++) {
          await tx.tripDay.create({
            data: { tripId: id, dayNumber: d, date: dateForDay(d) }
          });
          await tx.itineraryDay.create({
            data: { tripId: id, dayNumber: d, date: dateForDay(d), destinationId: trip.destinationId }
          });
        }
      }

      // 3. Update calendar dates for all remaining days
      for (let d = 1; d <= Math.min(oldDuration, newDuration); d++) {
        const dDate = dateForDay(d);
        await tx.tripDay.updateMany({
          where: { tripId: id, dayNumber: d },
          data: { date: dDate }
        });
        await tx.itineraryDay.updateMany({
          where: { tripId: id, dayNumber: d },
          data: { date: dDate }
        });
      }

      // 4. Handle Destination removal if requested
      if (removeDestinationId) {
        await tx.tripDestination.deleteMany({
          where: { tripId: id, destinationId: removeDestinationId }
        });
        if (trip.destinationId === removeDestinationId) {
          const remaining = trip.destinations.find(d => d.destinationId !== removeDestinationId);
          if (remaining) {
            await tx.trip.update({ where: { id }, data: { destinationId: remaining.destinationId } });
            await tx.itineraryDay.updateMany({
              where: { tripId: id, destinationId: removeDestinationId },
              data: { destinationId: remaining.destinationId }
            });
          }
        }
      }

      // 5. Update primary trip record
      return await tx.trip.update({
        where: { id },
        data: {
          title: title?.trim() || trip.title,
          startDate: newStartDate,
          endDate: newEndDate,
          travelerCount: travelerCount ? parseInt(travelerCount) : trip.travelerCount,
          travelStyle: travelStyle?.trim() || trip.travelStyle,
          travelType: travelType?.trim() || trip.travelType,
          startingCity: startingCity !== undefined ? (startingCity?.trim() || null) : trip.startingCity,
        },
        include: {
          destination: true,
          destinations: { include: { destination: true }, orderBy: { orderIndex: 'asc' } },
          startDetails: true,
          endDetails: true,
          tripDays: { orderBy: { dayNumber: 'asc' } },
          itineraryDays: {
            orderBy: { dayNumber: 'asc' },
            include: {
              destination: { select: { id: true, name: true } },
              newSlots: {
                orderBy: { position: 'asc' },
                include: {
                  blocks: {
                    orderBy: { orderIndex: 'asc' },
                    include: { spot: { select: { id: true, name: true, latitude: true, longitude: true } } },
                  },
                },
              },
            },
          },
        }
      });
    });

    // 6. Booking Reconciliation & Conflict Audit
    const bookingConflicts = [];

    // A) Audit Paid Travenic Marketplace Activities
    for (const mb of trip.bookings || []) {
      if (['CANCELLED', 'REFUNDED'].includes(mb.status)) continue;
      const issues = [];
      let scheduledDay = null;

      for (const td of trip.tripDays || []) {
        if (td.itineraryItems.some(item => item.activityId === mb.activityId)) {
          scheduledDay = td.dayNumber;
          break;
        }
      }
      if (!scheduledDay) {
        for (const iday of trip.itineraryDays || []) {
          for (const slot of iday.newSlots || []) {
            if (slot.blocks.some(b => b.spotId === mb.activity?.travelSpotId)) {
              scheduledDay = iday.dayNumber;
              break;
            }
          }
          if (scheduledDay) break;
        }
      }

      if (scheduledDay && scheduledDay > newDuration) {
        issues.push(`Booked for Day ${scheduledDay}, which has been removed because trip duration is now ${newDuration} days. (Paid: ₹${mb.totalAmount})`);
      }

      if (removeDestinationId && mb.activity?.travelSpot?.destinationId === removeDestinationId) {
        issues.push(`Activity is located in a destination that was removed from your circuit. (Paid: ₹${mb.totalAmount})`);
      }

      if (issues.length > 0) {
        bookingConflicts.push({
          id: mb.id,
          title: mb.activity?.name || 'Marketplace Activity',
          type: 'TRAVENIC_MARKETPLACE',
          platform: 'Travenic Marketplace',
          confirmationNo: mb.bookingRef,
          totalAmount: mb.totalAmount,
          status: mb.status,
          issues,
          resolutionPolicy: 'Full refund to original payment method or free date reschedule available.',
        });
      }
    }

    // B) Audit External Imported Bookings (Flights, Hotels, Trains)
    for (const eb of trip.externalBookings || []) {
      const issues = [];
      const ebDate = eb.checkIn || eb.departureTime;
      if (ebDate) {
        const d = new Date(ebDate);
        if (d < newStartDate || d > newEndDate) {
          issues.push(`Scheduled on ${d.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}, which is outside your new trip window (${newStartDate.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })} – ${newEndDate.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })})`);
        }
      }
      if (eb.dayNumber && eb.dayNumber > newDuration) {
        issues.push(`Attached to Day ${eb.dayNumber}, which was removed because trip duration is now ${newDuration} days`);
      }
      if (removeDestinationId && eb.toLocation?.toLowerCase().includes(removeDestinationId)) {
        issues.push(`Reservation belongs to a destination that was removed from your itinerary`);
      }
      if (issues.length > 0) {
        bookingConflicts.push({
          id: eb.id,
          title: eb.title,
          type: eb.type,
          platform: eb.platform || 'External Provider',
          confirmationNo: eb.confirmationNo,
          issues,
          resolutionPolicy: 'Reschedule directly through provider portal or update confirmation details.',
        });
      }
    }

    logger.info(`Trip ${id} modified: ${oldDuration}d -> ${newDuration}d, shift: ${dateShiftDays}d`);

    return res.status(200).json({
      message: 'Trip updated successfully.',
      trip: formatTripResponse(updatedTrip),
      summary: {
        durationChange: newDuration - oldDuration,
        newDuration,
        oldDuration,
        dateShiftDays,
        truncatedSpotsCount,
        conflictsCount: bookingConflicts.length,
      },
      bookingConflicts,
    });
  } catch (error) {
    logger.error('updateTrip error:', error);
    return res.status(500).json({ error: 'Failed to update trip.' });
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

    const queryWhere = (dayId.length > 5) ? { id: dayId } : { tripId_dayNumber: { tripId, dayNumber: parseInt(dayId) } };

    let day = await prisma.itineraryDay.findUnique({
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
      const tripDay = await prisma.tripDay.findUnique({
        where: { id: dayId },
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

      if (!tripDay) return res.status(404).json({ error: 'Day not found.' });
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
          activities: item.travelSpot?.activities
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
          activities: block.spot?.activities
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
      id: day.id,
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
          image: is.spot.imageUrl || null,
          visit_duration: is.spot.visitDurationMinutes,
          startTime: is.startTime || slot.startTime,
          endTime: is.endTime || slot.endTime,
          description: is.spot.description,
          orderIndex: idx,
          latitude: is.spot.latitude,
          longitude: is.spot.longitude,
          slug: is.spot.slug,
          distance_km: is.travelKmFromPrevious,
          travel_time_minutes: is.travelMinutesFromPrevious,
          geometry: is.route?.geometry,
          activities: is.spot?.activities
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

    const featureGate = await checkTripFeatureAccess(req.user.userId, tripId, 'Trip Collaborator Invites');
    if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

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

// Helper to format trip response
// ╔══════════════════════════════════════════════════════════════════════╗
// ║  TRIP TEMPLATES — publish a trip, browse, clone                      ║
// ╚══════════════════════════════════════════════════════════════════════╝

// POST /trips/:id/template  { publish: boolean }
async function publishTemplate(req, res) {
  try {
    const { id } = req.params;
    const publish = req.body?.publish !== false;

    const trip = await prisma.trip.findUnique({ where: { id }, select: { userId: true } });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.userId !== req.user.userId) return res.status(403).json({ error: 'Only the trip owner can publish it.' });

    const updated = await prisma.trip.update({ where: { id }, data: { isTemplate: publish } });
    return res.json({ message: publish ? 'Trip published as template.' : 'Template unpublished.', isTemplate: updated.isTemplate });
  } catch (error) {
    logger.error('publishTemplate error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /trips/templates/list — public gallery of published trips
async function listTemplates(req, res) {
  try {
    const templates = await prisma.trip.findMany({
      where: { isTemplate: true },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        title: true,
        startDate: true,
        endDate: true,
        travelerCount: true,
        totalBudget: true,
        travelStyle: true,
        travelType: true,
        startingCity: true,
        user: { select: { fullName: true } },
        destination: { select: { id: true, name: true, heroImage: true } },
        destinations: { orderBy: { orderIndex: 'asc' }, select: { destination: { select: { id: true, name: true, heroImage: true } } } },
        _count: { select: { itineraryDays: true } },
        itineraryDays: {
          orderBy: { dayNumber: 'asc' },
          select: {
            dayNumber: true,
            destination: { select: { name: true } },
            newSlots: {
              orderBy: { position: 'asc' },
              select: {
                slotType: true,
                blocks: {
                  orderBy: { orderIndex: 'asc' },
                  select: {
                    id: true,
                    title: true,
                    blockType: true,
                    duration: true,
                    description: true,
                    spot: { select: { id: true, name: true, imageUrl: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    return res.json({
      templates: templates.map(t => {
        const days = Math.max(t._count.itineraryDays, Math.round((new Date(t.endDate) - new Date(t.startDate)) / 86400000) + 1);
        const destinationList = t.destinations.length
          ? t.destinations.map(d => d.destination.name)
          : [t.destination?.name].filter(Boolean);

        const itineraryDayMap = new Map();
        (t.itineraryDays || []).forEach(day => {
          itineraryDayMap.set(day.dayNumber, day);
        });

        let totalSpots = 0;
        const dayPreviews = [];

        for (let dayNum = 1; dayNum <= days; dayNum++) {
          const day = itineraryDayMap.get(dayNum);
          const spots = [];
          if (day) {
            (day.newSlots || []).forEach(slot => {
              (slot.blocks || []).forEach(block => {
                if (block.spot?.name || block.title) {
                  totalSpots++;
                  spots.push({
                    id: block.id,
                    title: block.title || block.spot?.name,
                    slotType: slot.slotType,
                    duration: block.duration,
                    description: block.description,
                    spotName: block.spot?.name,
                    spotImage: block.spot?.imageUrl,
                  });
                }
              });
            });
          }

          dayPreviews.push({
            dayNumber: dayNum,
            destinationName: day?.destination?.name || destinationList[0] || 'Explore',
            spots,
          });
        }

        // Determine hero image
        const heroImage = t.destination?.heroImage
          || t.destinations.find(d => d.destination?.heroImage)?.destination?.heroImage
          || dayPreviews.flatMap(d => d.spots).find(s => s.spotImage)?.spotImage
          || 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=800&auto=format&fit=crop';

        return {
          id: t.id,
          title: t.title,
          days,
          travelerCount: t.travelerCount,
          totalBudget: t.totalBudget,
          travelStyle: t.travelStyle || 'Balanced',
          travelType: t.travelType || 'Adventure',
          startingCity: t.startingCity || null,
          author: t.user?.fullName || 'Traveler',
          heroImage,
          destinations: destinationList,
          totalSpots,
          dayPreviews,
        };
      }),
    });
  } catch (error) {
    logger.error('listTemplates error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /trips/templates/:id/clone — copy a template into my account with custom options
async function cloneTemplate(req, res) {
  try {
    const { id } = req.params;
    const userId = req.user.userId;

    const source = await prisma.trip.findUnique({
      where: { id },
      include: {
        destinations: { orderBy: { orderIndex: 'asc' } },
        itineraryDays: {
          orderBy: { dayNumber: 'asc' },
          include: { newSlots: { orderBy: { position: 'asc' }, include: { blocks: { orderBy: { orderIndex: 'asc' } } } } },
        },
      },
    });
    if (!source || !source.isTemplate) return res.status(404).json({ error: 'Template not found.' });

    const durationDays = Math.max(1, Math.round((new Date(source.endDate) - new Date(source.startDate)) / 86400000) + 1);
    const gate = await checkTripCreation(userId, {
      totalDays: durationDays,
      destinationCount: source.destinations.length || 1,
      isCircuit: false,
      applyTripPass: Boolean(req.body?.use_trip_pass || req.body?.apply_trip_pass),
    });
    if (!gate.allowed) {
      return res.status(gate.status).json(gate.body);
    }
    const startDate = req.body?.startDate ? new Date(req.body.startDate) : new Date(Date.now() + 7 * 86400000);
    startDate.setHours(0, 0, 0, 0);
    const endDate = new Date(startDate.getTime() + (durationDays - 1) * 86400000);

    const dateForDay = (dayNumber) => new Date(startDate.getTime() + (dayNumber - 1) * 86400000);

    const title = req.body?.title?.trim() || source.title;
    const travelerCount = req.body?.travelerCount ? parseInt(req.body.travelerCount) : source.travelerCount;
    const travelStyle = req.body?.travelStyle?.trim() || source.travelStyle || 'Balanced';
    const travelType = req.body?.travelType?.trim() || source.travelType || 'Adventure';
    const startingCity = req.body?.startingCity?.trim() || source.startingCity || null;
    const totalBudget = req.body?.totalBudget ? parseFloat(req.body.totalBudget) : source.totalBudget;

    const newTrip = await prisma.$transaction(async (tx) => {
      const trip = await tx.trip.create({
        data: {
          title,
          startDate,
          endDate,
          travelerCount,
          totalBudget,
          travelStyle,
          travelType,
          startingCity,
          status: 'DRAFT',
          clonedFromId: source.id,
          userId,
          stateId: source.stateId,
          destinationId: source.destinationId,
        },
      });

      if (source.destinations.length) {
        await tx.tripDestination.createMany({
          data: source.destinations.map(d => ({ tripId: trip.id, destinationId: d.destinationId, orderIndex: d.orderIndex })),
        });
      }

      await tx.tripDay.createMany({
        data: Array.from({ length: durationDays }, (_, i) => ({ tripId: trip.id, dayNumber: i + 1, date: dateForDay(i + 1) })),
      });

      for (const day of source.itineraryDays) {
        await tx.itineraryDay.create({
          data: {
            tripId: trip.id,
            dayNumber: day.dayNumber,
            date: dateForDay(day.dayNumber),
            destinationId: day.destinationId,
            newSlots: {
              create: day.newSlots.map(slot => ({
                slotType: slot.slotType,
                startTime: slot.startTime,
                endTime: slot.endTime,
                position: slot.position,
                blocks: {
                  create: slot.blocks.map(b => ({
                    blockType: b.blockType,
                    spotId: b.spotId,
                    title: b.title,
                    description: b.description,
                    startTime: b.startTime,
                    endTime: b.endTime,
                    duration: b.duration,
                    orderIndex: b.orderIndex,
                    metadata: b.metadata || {},
                    fromSpotId: b.fromSpotId,
                    toSpotId: b.toSpotId,
                    distanceKm: b.distanceKm,
                    travelTimeMinutes: b.travelTimeMinutes,
                    travelType: b.travelType,
                  })),
                },
              })),
            },
          },
        });
      }

      if (gate.consumePass) {
        const pass = await attachPassToTrip(userId, trip.id, tx);
        if (!pass) throw new Error('Trip Pass could not be attached. Please try again.');
      }

      return trip;
    });

    logger.info(`Trip template ${source.id} cloned to ${newTrip.id} by ${userId}`);
    return res.status(201).json({ message: 'Trip cloned! Adjust dates and make it yours.', tripId: newTrip.id });
  } catch (error) {
    logger.error('cloneTemplate error:', error);
    return res.status(500).json({ error: 'Failed to clone template.' });
  }
}

// Parse admin hub text: one hub per line — "Delhi: Overnight Volvo (12h, ₹1400) | Train to Chandigarh"
function parseHubInfo(hubInfo) {
  if (!hubInfo || !String(hubInfo).trim()) return { required: false, hubs: [] };
  const hubs = String(hubInfo).split('\n').map(line => {
    const idx = line.indexOf(':');
    if (idx === -1) return null;
    const city = line.slice(0, idx).trim();
    const options = line.slice(idx + 1).split('|').map(s => s.trim()).filter(Boolean);
    return city ? { city, options } : null;
  }).filter(Boolean);
  return { required: hubs.length > 0, hubs };
}

function formatTripResponse(trip) {
  return {
    id: trip.id,
    title: trip.title,
    startDate: trip.startDate,
    endDate: trip.endDate,
    travelerCount: trip.travelerCount,
    totalBudget: trip.totalBudget,
    status: trip.status,
    isTemplate: trip.isTemplate,
    startingCity: trip.startingCity || null,
    gateway: parseHubInfo(trip.destination?.hubInfo),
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

// DELETE /trips/:id
async function deleteTrip(req, res) {
  try {
    const { id } = req.params;
    const userId = req.user.userId;

    const trip = await prisma.trip.findUnique({
      where: { id },
    });

    if (!trip || (trip.isDemo && !VTM_LIVE_CONFIG.isDemoModeEnabled())) {
      return res.status(404).json({ error: 'Trip not found.' });
    }

    if (trip.userId !== userId) {
      return res.status(403).json({ error: 'Only the creator can delete this trip.' });
    }

    await prisma.$transaction(async (tx) => {
      await tx.tripChecklist.deleteMany({ where: { tripId: id } });
      await tx.tripNote.deleteMany({ where: { tripId: id } });
      await tx.tripShareToken.deleteMany({ where: { tripId: id } });
      await tx.spotVisit.deleteMany({ where: { tripId: id } });
      await tx.tripPass.updateMany({ where: { tripId: id }, data: { tripId: null, status: 'UNATTACHED' } });
      await tx.trip.delete({ where: { id } });
    });

    logger.info(`Trip deleted successfully: ${id} by user: ${userId}`);
    return res.status(200).json({ success: true, message: 'Trip deleted successfully.' });
  } catch (error) {
    logger.error('Failed to delete trip:', error);
    return res.status(500).json({ error: 'Failed to delete trip: ' + error.message });
  }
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
  acceptInvite,
  publishTemplate,
  listTemplates,
  cloneTemplate,
  updateTrip,
  deleteTrip
};
