const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth.middleware');
const bookingController = require('../controllers/booking.controller');

// ─── User Booking Routes ─────────────────────────────────────────
router.get('/', authenticate, bookingController.getUserBookings);
router.get('/:id', authenticate, bookingController.getBookingDetails);
router.get('/:id/pdf', authenticate, bookingController.getBookingPDF);
router.get('/:id/refund-preview', authenticate, bookingController.getRefundPreview);

/** Verify payment for an entire trip's cart (Snapshot-based) */
router.post('/verify-payment', authenticate, bookingController.verifyTripPayment);

/** Cancel a booking — auto-calculates refund per policy */
router.post('/:id/cancel', authenticate, bookingController.cancelBooking);

module.exports = router;
