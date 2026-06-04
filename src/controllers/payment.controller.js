const prisma = require('../config/database');
const logger = require('../utils/logger');
const razorpayService = require('../services/razorpay.service');

/**
 * Create a Razorpay order for an extra itinerary slot
 */
async function createSlotOrder(req, res) {
  try {
    if (!req.user || !req.user.userId) {
      throw new Error('User authentication data missing from request');
    }
    const userId = req.user.userId;
    const amount = 19900; // ₹199 in paise

    const receipt = `slot_${userId.substring(0, 8)}_${Date.now()}`;
    const order = await razorpayService.createRazorpayOrder(amount, receipt);

    await prisma.payment.create({
      data: {
        userId,
        amount: amount / 100,
        currency: 'INR',
        razorpayOrderId: order.id,
        status: 'PENDING',
        type: 'EXTRA_SLOT',
      },
    });

    res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      key: process.env.RAZORPAY_KEY_ID,
    });
  } catch (error) {
    console.error('createSlotOrder error details:', error);
    logger.error('createSlotOrder error:', {
      message: error.message,
      stack: error.stack,
      razorpayError: error.error, // Razorpay-specific error info
      userId: req.user?.userId
    });
    res.status(500).json({ 
      error: 'Failed to create payment order.', 
      details: error.message || 'Internal Server Error' 
    });
  }
}

/**
 * Create a Razorpay order for PRO plan upgrade
 */
async function createPlanOrder(req, res) {
  try {
    if (!req.user || !req.user.userId) {
      throw new Error('User authentication data missing from request');
    }
    const userId = req.user.userId;
    const amount = 99900; // ₹999 in paise for Lifetime Pro (or Annual)

    const receipt = `pro_${userId.substring(0, 8)}_${Date.now()}`;
    const order = await razorpayService.createRazorpayOrder(amount, receipt);

    await prisma.payment.create({
      data: {
        userId,
        amount: amount / 100,
        currency: 'INR',
        razorpayOrderId: order.id,
        status: 'PENDING',
        type: 'PLAN_UPGRADE',
      },
    });

    res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      key: process.env.RAZORPAY_KEY_ID,
    });
  } catch (error) {
    console.error('createPlanOrder error details:', error);
    logger.error('createPlanOrder error:', {
      message: error.message,
      stack: error.stack,
      razorpayError: error.error,
      userId: req.user?.userId
    });
    res.status(500).json({ 
      error: 'Failed to create payment order.', 
      details: error.message || 'Internal Server Error' 
    });
  }
}

// Transport bookings are now handled via the unified booking.controller.js


/**
 * Verify payment signature and update user quota/plan
 */
async function verifyPayment(req, res) {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    const isValid = razorpayService.verifyPaymentSignature(
      razorpay_order_id, razorpay_payment_id, razorpay_signature
    );

    if (!isValid) {
      return res.status(400).json({ error: 'Invalid payment signature.' });
    }

    // Payment is valid, update database
    const payment = await prisma.payment.findUnique({
      where: { razorpayOrderId: razorpay_order_id },
      include: { user: { select: { email: true } } }
    });

    if (!payment) {
      return res.status(404).json({ error: 'Payment record not found.' });
    }

    if (payment.status === 'SUCCESS') {
      return res.json({ message: 'Payment already processed.' });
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
      if (payment.type === 'PLAN_UPGRADE') {
        await tx.user.update({
          where: { id: payment.userId },
          data: { plan: 'PRO' },
        });
      } else if (payment.type === 'EXTRA_SLOT') {
        await tx.user.update({
          where: { id: payment.userId },
          data: { extraItinerarySlots: { increment: 1 } },
        });
      }
      // Note: BOOKING and TRANSPORT payments are verified via booking.controller.js
    });

    res.json({ success: true, message: 'Payment verified and account updated.' });
  } catch (error) {
    logger.error('verifyPayment error:', error);
    res.status(500).json({ error: 'Payment verification failed.' });
  }
}

module.exports = {
  createSlotOrder,
  createPlanOrder,
  verifyPayment,
};
