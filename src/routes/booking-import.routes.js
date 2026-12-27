const express = require('express');
const router = express.Router({ mergeParams: true }); // mergeParams to get tripId from parent
const authMiddleware = require('../middleware/auth.middleware');
const {
  importBooking,
  getBookings,
  updateBooking,
  deleteBooking,
  previewBooking
} = require('../controllers/bookingImport.controller');

router.use(authMiddleware);

// Preview (parse only, no save)
router.post('/preview', previewBooking);

// Import (parse + save)
router.post('/import', importBooking);

// List all bookings for a trip
router.get('/', getBookings);

// Update a booking
router.patch('/:id', updateBooking);

// Delete a booking
router.delete('/:id', deleteBooking);

module.exports = router;
