const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const { generateTripBill } = require('../controllers/billing.controller');

router.use(authMiddleware);

// POST /trips/:id/generate-bill
router.post('/trips/:id/generate-bill', generateTripBill);

module.exports = router;
