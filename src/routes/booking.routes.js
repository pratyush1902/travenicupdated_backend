const express = require('express');
const router = express.Router();
const bookingService = require('../services/booking.service');
const authenticate = require('../middleware/auth.middleware');
const logger = require('../utils/logger');
const prisma = require('../config/database');

/**
 * Get all bookings for the logged in user
 */
router.get('/', authenticate, async (req, res) => {
  try {
    const userId = req.user.userId;
    const bookings = await prisma.booking.findMany({
      where: { userId },
      include: {
        activity: true,
        transportListing: {
          include: { vehicleModel: true, provider: true },
        },
        trip: { select: { id: true, title: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ bookings });
  } catch (error) {
    logger.error('Error fetching bookings:', error);
    res.status(500).json({ error: process.env.NODE_ENV === 'production' ? 'Internal server error' : error.message });
  }
});

/**
 * Get a specific booking by ID
 */
router.get('/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.userId;
    
    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        activity: true,
        transportListing: {
          include: { vehicleModel: true, provider: true },
        },
        trip: {
          include: {
            destination: true
          }
        }
      }
    });

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    if (booking.userId !== userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied' });
    }

    res.json(booking);
  } catch (error) {
    logger.error('Error fetching booking by ID:', error);
    res.status(500).json({ error: process.env.NODE_ENV === 'production' ? 'Internal server error' : error.message });
  }
});

/**
 * Create a new marketplace booking (activity or transport — open to Free tier)
 */
router.post('/', authenticate, async (req, res) => {
  try {
    const { activityId, transportListingId, numberOfPersons = 1, tripId, type, scheduledDate, transportDetails } = req.body;
    const userId = req.user.userId;
    const qty = Math.max(1, parseInt(numberOfPersons, 10) || 1);
    const bookingType = type === 'TRANSPORT' || transportListingId ? 'TRANSPORT' : 'ACTIVITY';

    let totalAmount = 0;
    if (bookingType === 'TRANSPORT') {
      const listing = await prisma.transportListing.findUnique({ where: { id: transportListingId } });
      if (!listing) return res.status(404).json({ error: 'Transport listing not found' });
      totalAmount = listing.pricePerDay * qty;
    } else {
      const activity = await prisma.activity.findUnique({ where: { id: activityId } });
      if (!activity) return res.status(404).json({ error: 'Activity not found' });
      totalAmount = activity.price * qty;
    }

    const booking = await prisma.booking.create({
      data: {
        userId,
        type: bookingType,
        activityId: bookingType === 'ACTIVITY' ? activityId : null,
        transportListingId: bookingType === 'TRANSPORT' ? transportListingId : null,
        tripId: tripId || null,
        numberOfPersons: qty,
        scheduledDate: scheduledDate ? new Date(scheduledDate) : null,
        transportDetails: transportDetails
          ? (typeof transportDetails === 'string' ? transportDetails : JSON.stringify(transportDetails))
          : null,
        totalAmount,
        status: 'PENDING'
      }
    });

    res.status(201).json({ booking });
  } catch (error) {
    logger.error('Error creating marketplace booking:', error);
    res.status(500).json({ error: process.env.NODE_ENV === 'production' ? 'Internal server error' : error.message });
  }
});

/**
 * Create a payment order for a trip
 */
router.post('/create-order', authenticate, async (req, res) => {
  try {
    const { tripId } = req.body;
    const userId = req.user.userId;
    
    const result = await bookingService.createOrder(tripId, userId);
    res.json(result);
  } catch (error) {
    logger.error('Error creating order:', error);
    res.status(500).json({ error: process.env.NODE_ENV === 'production' ? 'Failed to create booking order' : error.message });
  }
});

/**
 * Verify payment signature
 */
router.post('/verify-payment', authenticate, async (req, res) => {
  try {
    const { paymentDetails, tripId } = req.body || {};
    const userId = req.user.userId;

    const result = await bookingService.verifyPayment(paymentDetails || req.body, tripId, userId);
    res.json(result);
  } catch (error) {
    logger.error('Error verifying payment:', error);
    res.status(400).json({ error: error.message || 'Payment verification failed' });
  }
});

/**
 * Confirm itinerary without activities (or manual confirm)
 */
router.post('/confirm-trip', authenticate, async (req, res) => {
  try {
    const { tripId } = req.body;
    const userId = req.user.userId;

    const trip = await prisma.trip.findUnique({
      where: { id: tripId },
      include: { bookings: true }
    });

    if (!trip || trip.userId !== userId) {
      return res.status(404).json({ error: 'Trip not found' });
    }

    const pendingBookings = trip.bookings.filter(b => b.status === 'PENDING');
    
    if (pendingBookings.length > 0) {
      return res.status(400).json({ error: 'Please pay for pending activities to confirm your trip.' });
    }

    await prisma.trip.update({
      where: { id: tripId },
      data: { status: 'CONFIRMED' }
    });

    res.json({ status: 'CONFIRMED' });
  } catch (error) {
    logger.error('Error confirming trip:', error);
    res.status(500).json({ error: process.env.NODE_ENV === 'production' ? 'Failed to confirm trip' : error.message });
  }
});

module.exports = router;
