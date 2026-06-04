const { generateBillForBooking } = require('../services/billing.service');
const prisma = require('../config/database');
const logger = require('../utils/logger');

// POST /trips/:id/generate-bill
async function generateTripBill(req, res) {
  try {
    const { id: tripId } = req.params;

    // Find the latest active booking for this trip
    // We assume any ACCEPTED booking can have a bill. If multiple, we take the latest.
    const booking = await prisma.booking.findFirst({
      where: { 
        tripId,
        status: { in: ['ACCEPTED'] }
      },
      orderBy: { createdAt: 'desc' }
    });

    if (!booking) {
      return res.status(404).json({ error: 'No accepted booking found for this trip to generate a bill.' });
    }

    // Access control: owner or admin
    if (booking.userId !== req.user.userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    const bill = await generateBillForBooking(booking.id);

    return res.status(200).json({
      message: 'Bill generated successfully.',
      bill
    });
  } catch (error) {
    logger.error('generateTripBill error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = { generateTripBill };
