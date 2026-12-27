const prisma = require('../config/database');
const logger = require('../utils/logger');
const { createBookingSchema } = require('../utils/validators');

// POST /bookings
async function createBooking(req, res) {
  try {
    const parsed = createBookingSchema.safeParse(req.body);
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors;
      const errorMsg = Object.entries(fieldErrors)
        .map(([field, msgs]) => `${field}: ${msgs.join(', ')}`)
        .join('; ');
      return res.status(400).json({ error: `Validation failed: ${errorMsg}`, details: fieldErrors });
    }

    const { tripId, activityId, numberOfPersons } = parsed.data;
    let totalAmount = 0;
    let finalTripId = tripId;

    if (activityId) {
      // Direct activity booking
      const activity = await prisma.activity.findUnique({
        where: { id: activityId },
      });
      if (!activity) {
        return res.status(404).json({ error: 'Activity not found.' });
      }
      totalAmount = activity.pricePerPerson * numberOfPersons;
    } else if (tripId) {
      // Whole trip booking
      const trip = await prisma.trip.findUnique({
        where: { id: tripId },
        include: {
          tripDays: {
            include: {
              itineraryItems: {
                include: { activity: true },
              },
            },
          },
        },
      });

      if (!trip) {
        return res.status(404).json({ error: 'Trip not found.' });
      }

      if (trip.userId !== req.user.userId) {
        return res.status(403).json({ error: 'Unauthorized. You can only book your own trips.' });
      }

      trip.tripDays.forEach(day => {
        day.itineraryItems.forEach(item => {
          if (item.activity) {
            totalAmount += item.activity.pricePerPerson * numberOfPersons;
          }
        });
      });
    }

    // Create booking and status log in a transaction
    const booking = await prisma.$transaction(async (tx) => {
      const newBooking = await tx.booking.create({
        data: {
          tripId: finalTripId || null,
          activityId: activityId || null,
          userId: req.user.userId,
          numberOfPersons,
          totalAmount,
          status: 'PENDING',
        },
      });

      await tx.bookingStatusLog.create({
        data: {
          bookingId: newBooking.id,
          toStatus: 'PENDING',
          note: activityId ? 'Individual activity booking created.' : 'Trip booking created.',
        },
      });

      return newBooking;
    });

    logger.info(`Booking created: ${booking.id} by user ${req.user.userId}`);

    return res.status(201).json({
      message: 'Booking created successfully.',
      booking,
    });
  } catch (error) {
    logger.error('createBooking error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /bookings/:id
async function getBooking(req, res) {
  try {
    const { id } = req.params;

    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        trip: {
          include: {
            destination: true,
            tripDays: {
              include: {
                itineraryItems: {
                  include: {
                    travelSpot: true,
                    activity: true,
                  },
                },
              },
            },
          },
        },
        statusLogs: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    // Access control: owner or admin
    if (booking.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    return res.status(200).json({ booking });
  } catch (error) {
    logger.error('getBooking error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /bookings
async function getUserBookings(req, res) {
  try {
    const bookings = await prisma.booking.findMany({
      where: { userId: req.user.userId },
      include: {
        trip: {
          select: { title: true, startDate: true, endDate: true },
        },
        activity: {
          select: { name: true, imageUrl: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({
      count: bookings.length,
      bookings,
    });
  } catch (error) {
    logger.error('getUserBookings error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = {
  createBooking,
  getBooking,
  getUserBookings,
};
