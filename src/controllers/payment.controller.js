const Razorpay = require('razorpay');
const crypto = require('crypto');
const prisma = require('../config/database');
const logger = require('../utils/logger');
const {
  SINGLE_TRIP_PRICE_INR,
  TRIP_PASS_PRICE_INR,
  getEntitlements,
  hasPassForTrip,
} = require('../services/entitlement.service');

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_SECRET,
});

async function createEntitlementOrder({ userId, amountInr, type, receiptPrefix, tripId = null }) {
  const amount = amountInr * 100; // paise
  const order = await razorpay.orders.create({
    amount,
    currency: 'INR',
    receipt: `${receiptPrefix}_${userId.substring(0, 8)}_${Date.now()}`,
  });

  await prisma.payment.create({
    data: {
      userId,
      amount: amountInr,
      currency: 'INR',
      razorpayOrderId: order.id,
      status: 'PENDING',
      type,
      tripId: tripId || null,
    },
  });

  return {
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    key: process.env.RAZORPAY_KEY_ID,
    product: type,
    priceInr: amountInr,
    tripId: tripId || null,
  };
}

/**
 * Create a Razorpay order for Single Trip Generation (₹99, adds 1 extra trip slot).
 */
async function createSingleTripOrder(req, res) {
  try {
    const userId = req.user.userId;
    const payload = await createEntitlementOrder({
      userId,
      amountInr: SINGLE_TRIP_PRICE_INR,
      type: 'EXTRA_SLOT',
      receiptPrefix: 'slot',
    });
    res.json(payload);
  } catch (error) {
    const msg = error?.error?.description || error?.message || 'Failed to create single trip payment order.';
    logger.error('createSingleTripOrder error:', { message: msg, userId: req.user?.userId });
    res.status(500).json({ error: msg });
  }
}

/**
 * Create a Razorpay order for a Whole Trip Pass (₹499, per-trip all features enabled).
 * Optional body.tripId upgrades an existing trip; without it the pass is
 * created unattached and auto-attaches to the next trip created.
 */
async function createTripPassOrder(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId } = req.body || {};

    if (tripId) {
      const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { userId: true } });
      if (!trip) return res.status(404).json({ error: 'Trip not found.' });
      if (trip.userId !== userId) return res.status(403).json({ error: 'Access denied.' });
      if (await hasPassForTrip(userId, tripId)) {
        return res.status(409).json({ error: 'This trip already has a Whole Trip Pass.' });
      }
    }

    const payload = await createEntitlementOrder({
      userId,
      amountInr: TRIP_PASS_PRICE_INR,
      type: 'TRIP_PASS',
      receiptPrefix: 'pass',
      tripId,
    });
    res.json(payload);
  } catch (error) {
    const msg = error?.error?.description || error?.message || 'Failed to create payment order.';
    logger.error('createTripPassOrder error:', { message: msg, userId: req.user?.userId });
    res.status(500).json({ error: msg });
  }
}

/**
 * GET /payments/entitlements — tier snapshot for the frontend
 */
async function getMyEntitlements(req, res) {
  try {
    const entitlements = await getEntitlements(req.user.userId);
    if (!entitlements) return res.status(404).json({ error: 'User not found.' });
    res.json(entitlements);
  } catch (error) {
    logger.error('getMyEntitlements error:', error);
    res.status(500).json({ error: 'Failed to load entitlements.' });
  }
}

/**
 * Create a Razorpay order for Transport Booking
 */
async function createTransportOrder(req, res) {
  try {
    const { listingId, tripId, amount } = req.body; // Amount in INR
    const userId = req.user.userId;

    const options = {
      amount: amount * 100, // paise
      currency: 'INR',
      receipt: `trans_${tripId.substring(0, 8)}_${Date.now()}`,
    };

    const order = await razorpay.orders.create(options);

    await prisma.$transaction(async (tx) => {
      // Create payment record
      await tx.payment.create({
        data: {
          userId,
          amount,
          currency: 'INR',
          razorpayOrderId: order.id,
          status: 'PENDING',
          type: 'TRANSPORT_BOOKING',
        },
      });

      // Update TripTransport with order ID
      await tx.tripTransport.update({
        where: { tripId },
        data: {
          razorpay_order_id: order.id,
          payment_status: 'PENDING'
        }
      });
    });

    res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      key: process.env.RAZORPAY_KEY_ID,
    });
  } catch (error) {
    logger.error('createTransportOrder error:', error);
    res.status(500).json({ error: 'Failed to create transport order.' });
  }
}

/**
 * Verify payment signature and update user quota/plan
 */
async function verifyPayment(req, res) {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    const body = razorpay_order_id + "|" + razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_SECRET)
      .update(body.toString())
      .digest('hex');

    if (!razorpay_signature || typeof razorpay_signature !== 'string') {
      return res.status(400).json({ error: 'Invalid payment signature.' });
    }

    const expectedBuffer = Buffer.from(expectedSignature, 'utf8');
    const signatureBuffer = Buffer.from(razorpay_signature, 'utf8');

    if (
      expectedBuffer.length !== signatureBuffer.length ||
      !crypto.timingSafeEqual(expectedBuffer, signatureBuffer)
    ) {
      return res.status(400).json({ error: 'Invalid payment signature.' });
    }

    // Payment is valid, update database
    const payment = await prisma.payment.findUnique({
      where: { razorpayOrderId: razorpay_order_id },
    });

    if (!payment) {
      return res.status(404).json({ error: 'Payment record not found.' });
    }

    if (payment.userId !== req.user.userId) {
      return res.status(403).json({ error: 'Unauthorized payment verification attempt.' });
    }

    if (payment.status === 'SUCCESS') {
      const entitlements = await getEntitlements(payment.userId);
      return res.json({ message: 'Payment already processed.', product: payment.type, entitlements });
    }

    await prisma.$transaction(async (tx) => {
      // Update payment record
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: 'SUCCESS',
          razorpayPaymentId: razorpay_payment_id,
          razorpaySignature: razorpay_signature,
        },
      });

      // Update user quota or plan
      if (payment.type === 'TRIP_PASS') {
        // Idempotent: paymentId is unique on trip_passes
        await tx.tripPass.create({
          data: {
            userId: payment.userId,
            paymentId: payment.id,
            amount: payment.amount,
            tripId: payment.tripId || null,
            status: payment.tripId ? 'ATTACHED' : 'UNATTACHED',
            attachedAt: payment.tripId ? new Date() : null,
          },
        });
      } else if (payment.type === 'PLAN_UPGRADE') {
        // Legacy product — still honored for pending orders
        await tx.user.update({
          where: { id: payment.userId },
          data: { plan: 'PRO' },
        });
      } else if (payment.type === 'EXTRA_SLOT') {
        await tx.user.update({
          where: { id: payment.userId },
          data: { extraItinerarySlots: { increment: 1 } },
        });
      } else if (payment.type === 'TRANSPORT_BOOKING') {
        await tx.tripTransport.updateMany({
          where: { razorpay_order_id: payment.razorpayOrderId },
          data: {
            is_paid: true,
            payment_status: 'SUCCESS',
            razorpay_payment_id: razorpay_payment_id
          }
        });
      }
    });

    const entitlements = await getEntitlements(payment.userId);
    res.json({
      success: true,
      message: 'Payment verified and account updated.',
      product: payment.type,
      tripId: payment.tripId || null,
      entitlements,
    });
  } catch (error) {
    logger.error('verifyPayment error:', error);
    res.status(500).json({ error: 'Payment verification failed.' });
  }
}

module.exports = {
  createSingleTripOrder,
  createTripPassOrder,
  getMyEntitlements,
  createTransportOrder,
  verifyPayment,
};
