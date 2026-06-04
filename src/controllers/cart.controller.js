const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const logger = require('../utils/logger');
const razorpayService = require('../services/razorpay.service');

// ─── GET /cart ──────────────────────────────────────────────────────────
async function getCart(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId } = req.query;

    const where = { userId };
    if (tripId) where.tripId = tripId;

    const items = await prisma.cartItem.findMany({
      where,
      include: {
        activity: { select: { id: true, name: true, imageUrl: true } },
        transportListing: {
          include: { provider: true, vehicleModel: true }
        },
        trip: { select: { id: true, title: true } }
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({ items });
  } catch (error) {
    logger.error('getCart error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ─── POST /cart ─────────────────────────────────────────────────────────
async function addToCart(req, res) {
  try {
    const userId = req.user.userId;
    const {
      tripId,
      type, // 'ACTIVITY' | 'TRANSPORT'
      activityId,
      transportListingId,
      numberOfPersons,
      scheduledDate,
      transportDetails,
      price
    } = req.body;

    if (!type || !price) {
      return res.status(400).json({ error: 'Missing required fields.' });
    }

    if (type === 'ACTIVITY' && !activityId) {
      return res.status(400).json({ error: 'Activity ID is required for ACTIVITY type.' });
    }

    if (type === 'TRANSPORT' && !transportListingId) {
      return res.status(400).json({ error: 'Transport Listing ID is required for TRANSPORT type.' });
    }

    // Check if same item already exists in cart for this trip
    const existing = await prisma.cartItem.findFirst({
      where: {
        userId,
        tripId,
        type,
        activityId: activityId || undefined,
        transportListingId: transportListingId || undefined,
      }
    });

    if (existing) {
      return res.status(400).json({ error: 'Item already in cart.' });
    }

    const cartItem = await prisma.cartItem.create({
      data: {
        userId,
        tripId,
        type,
        activityId,
        transportListingId,
        numberOfPersons: numberOfPersons || 1,
        scheduledDate: scheduledDate ? new Date(scheduledDate) : null,
        transportDetails: transportDetails ? JSON.stringify(transportDetails) : null,
        price
      }
    });

    return res.status(201).json({ message: 'Added to cart', item: cartItem });
  } catch (error) {
    logger.error('addToCart error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ─── DELETE /cart/:id ───────────────────────────────────────────────────
async function removeFromCart(req, res) {
  try {
    const { id } = req.params;
    const userId = req.user.userId;

    const cartItem = await prisma.cartItem.findUnique({ where: { id } });
    if (!cartItem) return res.status(404).json({ error: 'Item not found in cart.' });
    if (cartItem.userId !== userId) return res.status(403).json({ error: 'Access denied.' });

    await prisma.cartItem.delete({ where: { id } });

    return res.status(200).json({ message: 'Item removed from cart.' });
  } catch (error) {
    logger.error('removeFromCart error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ─── PATCH /cart/:id ───────────────────────────────────────────────────
async function updateCartItem(req, res) {
  try {
    const { id } = req.params;
    const userId = req.user.userId;
    const { numberOfPersons } = req.body;

    const cartItem = await prisma.cartItem.findUnique({
      where: { id },
      include: { activity: true }
    });

    if (!cartItem) return res.status(404).json({ error: 'Item not found in cart.' });
    if (cartItem.userId !== userId) return res.status(403).json({ error: 'Access denied.' });

    let newPrice = cartItem.price;
    if (cartItem.type === 'ACTIVITY' && cartItem.activity) {
      newPrice = cartItem.activity.price * (numberOfPersons || cartItem.numberOfPersons);
    }

    const updated = await prisma.cartItem.update({
      where: { id },
      data: {
        numberOfPersons: numberOfPersons || undefined,
        price: newPrice
      }
    });

    return res.status(200).json({ message: 'Cart updated', item: updated });
  } catch (error) {
    logger.error('updateCartItem error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ─── POST /cart/checkout ────────────────────────────────────────────────
async function checkoutCart(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId } = req.body; // Can be undefined for personal bookings

    // Get all cart items for this trip (or personal ones if tripId is null)
    const cartItems = await prisma.cartItem.findMany({
      where: { userId, tripId: tripId || null },
      include: {
        activity: true,
        transportListing: true,
      }
    });

    if (cartItems.length === 0) {
      return res.status(400).json({ error: 'Cart is empty.' });
    }

    // Verify trip if tripId is provided
    if (tripId) {
      const trip = await prisma.trip.findUnique({ where: { id: tripId } });
      if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    }

    const totalAmount = cartItems.reduce((sum, item) => sum + item.price, 0);

    if (totalAmount <= 0) {
      return res.status(400).json({ error: 'Total amount is zero. Cannot checkout.' });
    }

    // Generate Razorpay Order
    const amountInPaise = Math.round(totalAmount * 100);
    const receipt = `cart_${(tripId || 'personal').substring(0, 8)}_${Date.now()}`;
    const razorpayOrder = await razorpayService.createRazorpayOrder(amountInPaise, receipt);

    // Create single Payment record with snapshot of items
    // This allows us to recreate the bookings EXACTLY as they were when paid,
    // even if the user modifies their cart before verification.
    await prisma.payment.create({
      data: {
        userId,
        amount: totalAmount,
        currency: 'INR',
        razorpayOrderId: razorpayOrder.id,
        status: 'PENDING',
        type: 'BOOKING',
        metadata: {
          tripId: tripId || null,
          items: cartItems.map(item => ({
            id: item.id,
            type: item.type,
            activityId: item.activityId,
            transportListingId: item.transportListingId,
            numberOfPersons: item.numberOfPersons,
            price: item.price,
            scheduledDate: item.scheduledDate,
            transportDetails: item.transportDetails
          }))
        }
      }
    });

    return res.status(200).json({
      orderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
    });

    return res.status(200).json(result);
  } catch (error) {
    logger.error('checkoutCart error:', error);
    return res.status(500).json({ error: 'Checkout failed.' });
  }
}

module.exports = {
  getCart,
  addToCart,
  removeFromCart,
  updateCartItem,
  checkoutCart
};
