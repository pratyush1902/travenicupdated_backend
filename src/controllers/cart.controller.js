const prisma = require('../config/database');
const logger = require('../utils/logger');
const bookingService = require('../services/booking.service');

const CART_INCLUDE = {
  activity: {
    select: { id: true, name: true, imageUrl: true, price: true },
  },
  transportListing: {
    include: {
      vehicleModel: { select: { name: true, type: true, imageUrl: true } },
      provider: { select: { name: true, phone: true, rating: true } },
    },
  },
  trip: {
    select: { id: true, title: true },
  },
};

function parsePositiveQty(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.floor(n);
}

// GET /cart
async function getCart(req, res) {
  try {
    const userId = req.user.userId;
    const tripId = req.query?.tripId ? String(req.query.tripId).trim() : null;

    const items = await prisma.cartItem.findMany({
      where: {
        userId,
        ...(tripId ? { tripId } : {}),
      },
      include: CART_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });

    return res.json({ items });
  } catch (error) {
    logger.error('getCart error:', error);
    return res.status(500).json({ error: 'Failed to load cart.' });
  }
}

// POST /cart
async function addToCart(req, res) {
  try {
    const userId = req.user.userId;
    const {
      tripId: rawTripId,
      type = 'ACTIVITY',
      activityId,
      transportListingId,
      numberOfPersons = 1,
      scheduledDate,
      transportDetails,
    } = req.body || {};

    const qty = parsePositiveQty(numberOfPersons);
    if (!qty) {
      return res.status(400).json({ error: 'numberOfPersons must be a positive integer.' });
    }

    const bookingType = type === 'TRANSPORT' ? 'TRANSPORT' : 'ACTIVITY';
    const tripId = rawTripId ? String(rawTripId).trim() : null;

    if (tripId) {
      const trip = await prisma.trip.findFirst({
        where: { id: tripId, OR: [{ userId }, { members: { some: { userId } } }] },
        select: { id: true },
      });
      if (!trip) return res.status(404).json({ error: 'Trip not found or access denied.' });
    }

    let unitPrice = 0;
    if (bookingType === 'ACTIVITY') {
      if (!activityId) return res.status(400).json({ error: 'activityId is required for activity items.' });
      const activity = await prisma.activity.findUnique({
        where: { id: activityId },
        select: { id: true, price: true, isBookable: true },
      });
      if (!activity) return res.status(404).json({ error: 'Activity not found.' });
      unitPrice = activity.price;
    } else {
      if (!transportListingId) {
        return res.status(400).json({ error: 'transportListingId is required for transport items.' });
      }
      const listing = await prisma.transportListing.findUnique({
        where: { id: transportListingId },
        select: { id: true, pricePerDay: true },
      });
      if (!listing) return res.status(404).json({ error: 'Transport listing not found.' });
      unitPrice = listing.pricePerDay;
    }

    const effectiveDays =
      bookingType === 'TRANSPORT' && transportDetails && typeof transportDetails === 'object' && Number(transportDetails.days) > 1
        ? Math.floor(Number(transportDetails.days))
        : 1;
    const totalPrice = Number((unitPrice * qty * effectiveDays).toFixed(2));
    const serializedTransportDetails =
      transportDetails == null
        ? null
        : typeof transportDetails === 'string'
          ? transportDetails
          : JSON.stringify(transportDetails);

    const parsedDate = scheduledDate ? new Date(scheduledDate) : null;
    if (parsedDate && Number.isNaN(parsedDate.getTime())) {
      return res.status(400).json({ error: 'Invalid scheduledDate.' });
    }

    const item = await prisma.cartItem.create({
      data: {
        userId,
        tripId,
        type: bookingType,
        activityId: bookingType === 'ACTIVITY' ? activityId : null,
        transportListingId: bookingType === 'TRANSPORT' ? transportListingId : null,
        numberOfPersons: qty,
        scheduledDate: parsedDate,
        transportDetails: serializedTransportDetails,
        price: totalPrice,
      },
      include: CART_INCLUDE,
    });

    return res.status(201).json({ message: 'Added to cart.', item });
  } catch (error) {
    logger.error('addToCart error:', error);
    return res.status(500).json({ error: 'Failed to add item to cart.' });
  }
}

// PATCH /cart/:id
async function updateCartItem(req, res) {
  try {
    const userId = req.user.userId;
    const { id } = req.params;
    const qty = parsePositiveQty(req.body?.numberOfPersons);
    if (!qty) {
      return res.status(400).json({ error: 'numberOfPersons must be a positive integer.' });
    }

    const existing = await prisma.cartItem.findUnique({
      where: { id },
      include: {
        activity: { select: { price: true } },
        transportListing: { select: { pricePerDay: true } },
      },
    });
    if (!existing) return res.status(404).json({ error: 'Cart item not found.' });
    if (existing.userId !== userId) return res.status(403).json({ error: 'Access denied.' });

    const unitPrice =
      existing.type === 'TRANSPORT'
        ? existing.transportListing?.pricePerDay ?? (existing.price / Math.max(1, existing.numberOfPersons))
        : existing.activity?.price ?? (existing.price / Math.max(1, existing.numberOfPersons));

    const item = await prisma.cartItem.update({
      where: { id },
      data: {
        numberOfPersons: qty,
        price: Number((unitPrice * qty).toFixed(2)),
      },
      include: CART_INCLUDE,
    });

    return res.json({ item });
  } catch (error) {
    logger.error('updateCartItem error:', error);
    return res.status(500).json({ error: 'Failed to update cart item.' });
  }
}

// DELETE /cart/:id
async function removeFromCart(req, res) {
  try {
    const userId = req.user.userId;
    const { id } = req.params;

    const existing = await prisma.cartItem.findUnique({ where: { id }, select: { userId: true } });
    if (!existing) return res.status(404).json({ error: 'Cart item not found.' });
    if (existing.userId !== userId) return res.status(403).json({ error: 'Access denied.' });

    await prisma.cartItem.delete({ where: { id } });
    return res.json({ success: true });
  } catch (error) {
    logger.error('removeFromCart error:', error);
    return res.status(500).json({ error: 'Failed to remove cart item.' });
  }
}

// POST /cart/checkout — Marketplace checkout works for all users including Free tier
async function checkoutCart(req, res) {
  try {
    const userId = req.user.userId;
    const rawTripId = req.body?.tripId;
    const tripId = rawTripId ? String(rawTripId).trim() : null;

    const items = await prisma.cartItem.findMany({
      where: { userId, tripId },
      include: CART_INCLUDE,
    });

    if (items.length === 0) {
      return res.status(400).json({ error: 'No cart items found to checkout.' });
    }

    const result = await bookingService.createCartOrder({ items, tripId, userId });
    return res.json(result);
  } catch (error) {
    const errMsg = error?.error?.description || error?.message || 'Failed to checkout cart.';
    logger.error('checkoutCart error:', errMsg);
    return res.status(500).json({ error: errMsg });
  }
}

module.exports = {
  getCart,
  addToCart,
  updateCartItem,
  removeFromCart,
  checkoutCart,
};
