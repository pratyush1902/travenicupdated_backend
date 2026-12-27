const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const adminMiddleware = require('../middleware/admin.middleware');
const { getAdminBookings, acceptBooking, rejectBooking } = require('../controllers/admin.booking.controller');

router.use(authMiddleware, adminMiddleware);

router.get('/', getAdminBookings);
router.post('/:id/accept', acceptBooking);
router.patch('/:id/confirm', acceptBooking); // Alias for confirm
router.post('/:id/reject', rejectBooking);

module.exports = router;
