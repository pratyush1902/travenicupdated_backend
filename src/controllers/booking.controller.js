const prisma = require('../config/database');
const razorpayService = require('../services/razorpay.service');
const logger = require('../utils/logger');
const { generateBookingPDF } = require('../utils/pdf');

/**
 * Controller for handling user bookings and atomic payments
 */

/** Get all bookings for the logged in user */
async function getUserBookings(req, res) {
  try {
    const bookings = await prisma.booking.findMany({
      where: { userId: req.user.userId },
      include: {
        activity: { select: { name: true, imageUrl: true } },
        trip: { select: { title: true } },
        tripTransport: {
          include: {
            listing: {
              include: {
                vehicleModel: true,
                provider: true,
              }
            }
          }
        }
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ bookings });
  } catch (error) {
    logger.error('getUserBookings error:', error);
    res.status(500).json({ error: 'Failed to fetch your bookings.' });
  }
}

/** Get detailed info for a specific booking */
async function getBookingDetails(req, res) {
  try {
    const { id } = req.params;
    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        activity: true,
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
        tripTransport: {
          include: {
            listing: {
              include: {
                vehicleModel: true,
                provider: true,
              }
            }
          }
        },
        user: {
          select: { fullName: true, email: true },
        },
        statusLogs: {
          orderBy: { createdAt: 'desc' },
        },
        bill: {
          include: { billItems: true }
        }
      },
    });

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    // Authorization check
    if (booking.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied to this booking.' });
    }

    res.json(booking);
  } catch (error) {
    logger.error('getBookingDetails error:', error);
    res.status(500).json({ error: 'Failed to fetch booking details.' });
  }
}

/** Generate and stream a PDF receipt for a booking */
async function getBookingPDF(req, res) {
  try {
    const { id } = req.params;
    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        activity: true,
        trip: { include: { destination: true } },
        user: { select: { fullName: true, email: true } }
      }
    });

    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (booking.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Unauthorized.' });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=booking-${booking.bookingRef || id}.pdf`);

    generateBookingPDF(booking, res);
  } catch (error) {
    logger.error('getBookingPDF error:', error);
    res.status(500).json({ error: 'Failed to generate PDF.' });
  }
}

/** Preview refund amount before cancellation */
async function getRefundPreview(req, res) {
  try {
    const { id } = req.params;
    const booking = await prisma.booking.findUnique({
      where: { id },
    });

    if (!booking) return res.status(404).json({ error: 'Booking not found.' });

    // Tiered Refund Policy Logic
    const now = new Date();
    const scheduledDate = booking.scheduledDate ? new Date(booking.scheduledDate) : null;
    
    let refundPercentage = 100;
    let message = 'Full refund available.';

    if (scheduledDate) {
      const hoursUntil = (scheduledDate - now) / (1000 * 60 * 60);
      
      if (hoursUntil < 24) {
        refundPercentage = 0;
        message = 'Cancellations within 24 hours are non-refundable.';
      } else if (hoursUntil < 72) {
        refundPercentage = 50;
        message = '50% refund for cancellations within 72 hours.';
      } else if (hoursUntil < 168) {
        refundPercentage = 75;
        message = '75% refund for cancellations within 1 week.';
      }
    }

    const refundAmount = (booking.totalAmount * refundPercentage) / 100;

    res.json({
      bookingId: id,
      totalPaid: booking.totalAmount,
      refundPercentage,
      refundAmount,
      policyMessage: message
    });
  } catch (error) {
    logger.error('getRefundPreview error:', error);
    res.status(500).json({ error: 'Failed to calculate refund preview.' });
  }
}

/** Atomic Payment Verification & Booking Creation */
async function verifyTripPayment(req, res) {
  try {
    const { tripId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
    
    console.log('--- Payment Verification Started ---');
    
    const isValid = razorpayService.verifyPaymentSignature(
      razorpay_order_id, razorpay_payment_id, razorpay_signature
    );
    
    if (!isValid) {
      logger.error('Invalid payment signature', { razorpay_order_id, razorpay_payment_id });
      return res.status(400).json({ error: 'Invalid payment signature.' });
    }

    const payment = await prisma.payment.findUnique({
      where: { razorpayOrderId: razorpay_order_id },
    });

    if (!payment) {
      logger.error('Payment record not found', { razorpay_order_id });
      return res.status(404).json({ error: 'Payment record not found.' });
    }

    if (payment.status === 'SUCCESS') {
      return res.json({ message: 'Payment already processed.' });
    }

    const metadata = payment.metadata;
    if (!metadata || !metadata.items) {
      logger.error('Payment snapshot missing items', { paymentId: payment.id });
      return res.status(400).json({ error: 'Payment snapshot missing items.' });
    }

    const finalTripId = tripId || metadata.tripId;

    await prisma.$transaction(async (tx) => {
      // 1. Update Payment
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: 'SUCCESS',
          razorpayPaymentId: razorpay_payment_id,
          razorpaySignature: razorpay_signature,
        },
      });

      // 2. Create Bookings from Metadata Snapshot
      for (const item of metadata.items) {
        const bookingData = {
          userId: payment.userId,
          tripId: finalTripId,
          type: item.type,
          numberOfPersons: item.numberOfPersons,
          totalAmount: item.price,
          status: 'PAID',
          scheduledDate: item.scheduledDate ? new Date(item.scheduledDate) : null,
          razorpayOrderId: razorpay_order_id,
          razorpayPaymentId: razorpay_payment_id,
        };

        if (item.type === 'ACTIVITY') {
          bookingData.activityId = item.activityId;
          
          const newBooking = await tx.booking.create({
            data: bookingData,
          });

          await tx.bookingStatusLog.create({
            data: {
              bookingId: newBooking.id,
              toStatus: 'PAID',
              note: 'Confirmed via atomic checkout.',
            },
          });
        } else if (item.type === 'TRANSPORT') {
          const transport = await tx.tripTransport.upsert({
            where: { tripId: finalTripId },
            update: {
              listingId: item.transportListingId,
              rentalDetails: item.transportDetails,
            },
            create: {
              tripId: finalTripId,
              listingId: item.transportListingId,
              rentalDetails: item.transportDetails,
            },
          });
          bookingData.transportId = transport.id;

          // Check if a booking already exists for this transportId to enforce unique constraint
          const existingBooking = await tx.booking.findUnique({
            where: { transportId: transport.id },
          });

          let targetBookingId;
          if (existingBooking) {
            targetBookingId = existingBooking.id;
            await tx.booking.update({
              where: { id: existingBooking.id },
              data: {
                status: 'PAID',
                totalAmount: item.price,
                numberOfPersons: item.numberOfPersons,
                razorpayOrderId: razorpay_order_id,
                razorpayPaymentId: razorpay_payment_id,
                scheduledDate: item.scheduledDate ? new Date(item.scheduledDate) : null,
                transportDetails: item.transportDetails,
              },
            });
          } else {
            const newBooking = await tx.booking.create({
              data: bookingData,
            });
            targetBookingId = newBooking.id;
          }

          await tx.bookingStatusLog.create({
            data: {
              bookingId: targetBookingId,
              toStatus: 'PAID',
              note: existingBooking 
                ? 'Updated existing transport booking to PAID via atomic checkout.' 
                : 'Confirmed transport booking via atomic checkout.',
            },
          });
        }
      }

      // 3. Clear Cart
      const itemIds = metadata.items.map(i => i.id).filter(Boolean);
      if (itemIds.length > 0) {
        await tx.cartItem.deleteMany({
          where: { id: { in: itemIds } }
        });
      }
    });

    res.json({ success: true, message: 'Payment verified and bookings confirmed.' });
  } catch (error) {
    logger.error('verifyTripPayment error:', error);
    res.status(500).json({ error: 'Payment verification failed.', details: error.message });
  }
}

/** Cancel a booking and initiate refund processing */
async function cancelBooking(req, res) {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const booking = await prisma.booking.findUnique({
      where: { id },
    });

    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (booking.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Unauthorized.' });
    }

    if (booking.status === 'CANCELLED' || booking.status === 'REFUNDED') {
      return res.status(400).json({ error: 'Booking is already cancelled or refunded.' });
    }

    // Here we would typically calculate refund percentage and initiate Razorpay refund
    // For now, we update status and log it.
    await prisma.$transaction(async (tx) => {
      await tx.booking.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancellationReason: reason || 'Cancelled by user',
        },
      });

      await tx.bookingStatusLog.create({
        data: {
          bookingId: id,
          fromStatus: booking.status,
          toStatus: 'CANCELLED',
          note: reason || 'Cancelled by user via dashboard',
        },
      });
    });

    res.json({ success: true, message: 'Booking cancelled successfully.' });
  } catch (error) {
    logger.error('cancelBooking error:', error);
    res.status(500).json({ error: 'Failed to cancel booking.' });
  }
}

module.exports = {
  getUserBookings,
  getBookingDetails,
  getBookingPDF,
  getRefundPreview,
  verifyTripPayment,
  cancelBooking,
};
