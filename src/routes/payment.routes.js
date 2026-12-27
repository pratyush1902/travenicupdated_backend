const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth.middleware');
const {
  createTripPassOrder,
  createSingleTripOrder,
  getMyEntitlements,
  createTransportOrder,
  verifyPayment,
} = require('../controllers/payment.controller');

router.use(authenticate);

// Single Trip Generation (₹99) — adds +1 trip generation slot (EXTRA_SLOT)
router.post('/create-single-trip-order', createSingleTripOrder);

// Whole Trip Pass (₹499/trip) — unlocks all features for an entire trip
router.post('/create-trip-pass-order', createTripPassOrder);
router.get('/entitlements', getMyEntitlements);

router.post('/create-transport-order', createTransportOrder);
router.post('/verify', verifyPayment);

module.exports = router;
