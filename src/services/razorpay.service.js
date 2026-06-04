const Razorpay = require('razorpay');
const crypto = require('crypto');
const logger = require('../utils/logger');

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID || 'dummy_key',
  key_secret: process.env.RAZORPAY_SECRET || 'dummy_secret',
});

/**
 * Creates a Razorpay order
 * @param {number} amount - Amount in paise
 * @param {string} receipt - Unique receipt ID (e.g. bill ID)
 */
async function createRazorpayOrder(amount, receipt) {
  try {
    const options = {
      amount: amount, // in paise
      currency: 'INR',
      receipt: receipt,
    };
    const order = await razorpay.orders.create(options);
    return order;
  } catch (error) {
    logger.error('Razorpay createOrder error:', error);
    throw error;
  }
}

/**
 * Verifies Razorpay payment signature from client
 */
function verifyPaymentSignature(orderId, paymentId, signature) {
  const secret = process.env.RAZORPAY_SECRET || 'dummy_secret';
  const generatedSignature = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  
  return generatedSignature === signature;
}

/**
 * Verifies Razorpay webhook signature
 */
function verifyWebhookSignature(body, signature) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET || 'your_webhook_secret_here';
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(JSON.stringify(body))
    .digest('hex');
  
  return expectedSignature === signature;
}

/**
 * Initiates a refund for a payment
 * @param {string} paymentId - Razorpay payment ID
 * @param {number} amount - Amount in paise (optional, full refund if null)
 */
async function initiateRefund(paymentId, amount = null) {
  try {
    const options = {};
    if (amount) options.amount = amount;
    
    const refund = await razorpay.payments.refund(paymentId, options);
    return refund;
  } catch (error) {
    logger.error('Razorpay initiateRefund error:', error);
    throw error;
  }
}

module.exports = {
  createRazorpayOrder,
  verifyPaymentSignature,
  verifyWebhookSignature,
  initiateRefund,
};
