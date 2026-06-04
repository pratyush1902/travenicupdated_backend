const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const adminMiddleware = require('../middleware/admin.middleware');
const { getAdminBookings, acceptBooking, rejectBooking, processRefund, getBookingStats } = require('../controllers/admin.booking.controller');

router.use(authMiddleware, adminMiddleware);

router.get('/stats', getBookingStats);
router.get('/', getAdminBookings);
router.post('/:id/accept', acceptBooking);
router.patch('/:id/confirm', acceptBooking); // Alias for confirm
router.post('/:id/reject', rejectBooking);
router.post('/:id/refund', processRefund);

module.exports = router;
