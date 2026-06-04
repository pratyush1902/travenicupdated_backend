const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth.middleware');
const { createSlotOrder, createPlanOrder, verifyPayment } = require('../controllers/payment.controller');

router.use(authenticate);

router.post('/create-slot-order', createSlotOrder);
router.post('/create-plan-order', createPlanOrder);
router.post('/verify', verifyPayment);

module.exports = router;
