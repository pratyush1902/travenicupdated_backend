const express = require('express');
const router = express.Router();
const { getDeals, createDeal } = require('../controllers/marketplace.controller');
const authMiddleware = require('../middleware/auth.middleware');

router.get('/deals', authMiddleware, getDeals);
router.post('/deals', authMiddleware, createDeal); // Admin protected inside controller

module.exports = router;
