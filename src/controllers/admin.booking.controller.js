const prisma = require('../config/database');
const logger = require('../utils/logger');
const razorpayService = require('../services/razorpay.service');
const emailUtils = require('../utils/email');

// Helper to update booking status and log it
async function updateBookingStatus(bookingId, toStatus, note = '') {
  return await prisma.$transaction(async (tx) => {
    const booking = await tx.booking.findUnique({ where: { id: bookingId } });
    if (!booking) throw new Error('Booking not found');

    const updatedBooking = await tx.booking.update({
      where: { id: bookingId },
      data: { status: toStatus },
    });

    await tx.bookingStatusLog.create({
      data: {
        bookingId,
        fromStatus: booking.status,
        toStatus,
        note,
      },
    });

    return updatedBooking;
  });
}

// GET /admin/bookings/stats
async function getBookingStats(req, res) {
  try {
    const bookings = await prisma.booking.findMany({
      select: {
        status: true,
        type: true,
        totalAmount: true,
        refundAmount: true,
      }
    });

    let totalRevenue = 0;
    let totalRefunded = 0;
    let pendingCount = 0;
    let activityCount = 0;
    let transportCount = 0;

    bookings.forEach(b => {
      if (b.status === 'PAID' || b.status === 'CONFIRMED' || b.status === 'COMPLETED') {
        totalRevenue += b.totalAmount;
      }
      if (b.status === 'REFUNDED' && b.refundAmount) {
        totalRefunded += b.refundAmount;
      }
      if (b.status === 'PENDING') {
        pendingCount++;
      }
      if (b.type === 'ACTIVITY') activityCount++;
      if (b.type === 'TRANSPORT') transportCount++;
    });

    return res.status(200).json({
      totalBookings: bookings.length,
      totalRevenue,
      totalRefunded,
      pendingCount,
      activityCount,
      transportCount
    });
  } catch (error) {
    logger.error('getBookingStats error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /admin/bookings
async function getAdminBookings(req, res) {
  try {
    const { status, type, search } = req.query;

    const where = {};
    if (status) where.status = status;
    if (type) where.type = type;
    if (search) {
      where.OR = [
        { bookingRef: { contains: search, mode: 'insensitive' } },
        { user: { fullName: { contains: search, mode: 'insensitive' } } },
        { user: { email: { contains: search, mode: 'insensitive' } } }
      ];
    }

    const bookings = await prisma.booking.findMany({
      where,
      include: {
        user: { select: { id: true, fullName: true, email: true } },
        trip: { select: { id: true, title: true } },
        activity: { select: { id: true, name: true } },
        payment: { select: { razorpayOrderId: true, razorpayPaymentId: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({ count: bookings.length, bookings });
  } catch (error) {
    logger.error('getAdminBookings error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

const { generateBillForBooking } = require('../services/billing.service');

// POST /admin/bookings/:id/accept
async function acceptBooking(req, res) {
  try {
    const { id } = req.params;
    const { note } = req.body;

    const booking = await updateBookingStatus(id, 'ACCEPTED', note || 'Accepted by admin.');

    // Generate bill automatically
    let bill = null;
    try {
      bill = await generateBillForBooking(id);
    } catch (billError) {
      logger.error('Failed to generate bill during acceptance:', billError);
      // We don't fail the whole request, but log it
    }

    logger.info(`Booking ACCEPTED: ${id} by admin ${req.user.userId}`);
    return res.status(200).json({ 
      message: 'Booking accepted and bill generated.', 
      booking,
      bill 
    });
  } catch (error) {
    logger.error('acceptBooking error:', error);
    if (error.message === 'Booking not found') return res.status(404).json({ error: error.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /admin/bookings/:id/reject
async function rejectBooking(req, res) {
  try {
    const { id } = req.params;
    const { note } = req.body;

    const booking = await updateBookingStatus(id, 'REJECTED', note || 'Rejected by admin.');

    logger.info(`Booking REJECTED: ${id} by admin ${req.user.userId}`);
    return res.status(200).json({ message: 'Booking rejected.', booking });
  } catch (error) {
    logger.error('rejectBooking error:', error);
    if (error.message === 'Booking not found') return res.status(404).json({ error: error.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /admin/bookings/:id/refund
async function processRefund(req, res) {
  try {
    const { id } = req.params;
    const { amount, reason } = req.body; // Optional custom amount override

    const booking = await prisma.booking.findUnique({
      where: { id },
      include: {
        user: { select: { email: true } },
        activity: { select: { name: true } },
        payment: true
      },
    });

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found.' });
    }

    const paymentId = booking.razorpayPaymentId || booking.payment?.razorpayPaymentId;
    if (!paymentId) {
      return res.status(400).json({ error: 'No payment associated with this booking.' });
    }

    if (booking.status === 'REFUNDED') {
      return res.status(400).json({ error: 'Booking is already refunded.' });
    }

    // Determine refund amount
    const refundAmount = amount ? parseFloat(amount) : booking.totalAmount;
    if (refundAmount <= 0) {
      return res.status(400).json({ error: 'Refund amount must be greater than zero.' });
    }

    const refundAmountPaise = Math.round(refundAmount * 100);
    const refund = await razorpayService.initiateRefund(paymentId, refundAmountPaise);

    const updatedBooking = await prisma.booking.update({
      where: { id },
      data: {
        status: 'REFUNDED',
        refundId: refund.id,
        refundAmount: refundAmount,
        refundedAt: new Date(),
        statusLogs: {
          create: {
            fromStatus: booking.status,
            toStatus: 'REFUNDED',
            note: `Refund processed manually by admin: ${refund.id}. Reason: ${reason || 'Admin action'}`,
          },
        },
      },
    });

    // Send Email
    await emailUtils.sendRefundInitiatedEmail(booking.user.email, {
      reference: booking.bookingRef || booking.id.slice(-8).toUpperCase(),
      title: booking.activity?.name || 'Your Experience',
      amount: refundAmount,
      percentage: Math.round((refundAmount / booking.totalAmount) * 100),
      reason: reason || 'Processed by administrator'
    });

    logger.info(`Manual refund processed for booking ${id} by admin ${req.user.userId}`);
    return res.status(200).json({ message: 'Refund processed successfully.', refund, booking: updatedBooking });
  } catch (error) {
    logger.error('processRefund error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = {
  getBookingStats,
  getAdminBookings,
  acceptBooking,
  rejectBooking,
  processRefund,
};
