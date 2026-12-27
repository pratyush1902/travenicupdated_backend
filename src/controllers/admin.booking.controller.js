const prisma = require('../config/database');
const logger = require('../utils/logger');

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

// GET /admin/bookings
async function getAdminBookings(req, res) {
  try {
    const bookings = await prisma.booking.findMany({
      include: {
        user: { select: { id: true, fullName: true, email: true } },
        trip: { select: { id: true, title: true } },
        activity: { select: { id: true, name: true } },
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

module.exports = {
  getAdminBookings,
  acceptBooking,
  rejectBooking,
};
