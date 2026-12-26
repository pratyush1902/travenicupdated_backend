
const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');

router.get('/', async (req, res, next) => {
  try {
    const { destinationId, category } = req.query;
    
    if (!destinationId) {
      return res.status(400).json({ error: 'destinationId is required' });
    }

    const where = {
      destinationId,
      isActive: true,
      verifiedAt: { not: null },
      ...VTM_LIVE_CONFIG.getDemoFilter(),
    };

    if (category) {
      where.category = category;
    }

    const listings = await prisma.exclusiveListing.findMany({
      where,
      orderBy: { displayOrder: 'asc' }
    });

    res.json(listings);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
