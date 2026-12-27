const crypto = require('crypto');
const prisma = require('../config/database');
const logger = require('../utils/logger');

async function getDeals(req, res) {
  try {
    const deals = await prisma.marketplace_exclusives.findMany({
      orderBy: { createdAt: 'desc' }
    });
    return res.status(200).json({ deals });
  } catch (error) {
    logger.error('Error fetching deals:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

async function createDeal(req, res) {
  try {
    if (req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Unauthorized. Admins only.' });
    }

    const { title, description, price, discount, validUntil, imageUrl } = req.body;
    
    if (!title || !price) {
      return res.status(400).json({ error: 'Missing title or price.' });
    }

    const newDeal = await prisma.marketplace_exclusives.create({
      data: {
        id: crypto.randomUUID(),
        title,
        description,
        price,
        discount,
        validUntil: validUntil ? new Date(validUntil) : null,
        imageUrl,
        updatedAt: new Date(),
      }
    });

    return res.status(201).json({ message: 'Deal created', deal: newDeal });
  } catch (error) {
    logger.error('Error creating deal:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = { getDeals, createDeal };
