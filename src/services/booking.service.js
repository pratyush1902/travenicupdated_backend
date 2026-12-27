const Razorpay = require('razorpay');
const crypto = require('crypto');
const prisma = require('../config/database');
const logger = require('../utils/logger');

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_SECRET,
});

async function createRazorpayBookingOrder(amountInr, receiptLabel) {
  const options = {
    amount: Math.round(amountInr * 100), // Razorpay expects paise
    currency: 'INR',
    receipt: receiptLabel,
  };

  let orderId = `fake_order_${Date.now()}`;
  if (process.env.RAZORPAY_SECRET && process.env.RAZORPAY_SECRET !== 'your_razorpay_secret_here') {
    const order = await razorpay.orders.create(options);
    orderId = order.id;
  }

  return {
    orderId,
    amount: options.amount,
    currency: options.currency,
  };
}

/**
 * Create a Razorpay order for a trip's pending bookings
 */
async function createOrder(tripId, userId) {
  try {
    const bookings = await prisma.booking.findMany({
      where: {
        userId,
        tripId: tripId || null,
        status: 'PENDING',
      },
      include: { activity: true, transportListing: true },
    });

    const totalAmount = bookings.reduce((sum, b) => sum + b.totalAmount, 0);
    if (totalAmount <= 0) {
      return { status: 'NO_PAYMENT_REQUIRED' };
    }

    const prefix = tripId ? tripId.substring(0, 8) : 'mkt';
    const orderData = await createRazorpayBookingOrder(totalAmount, `rcpt_${prefix}_${Date.now()}`);

    await prisma.booking.updateMany({
      where: { id: { in: bookings.map((b) => b.id) } },
      data: { razorpayOrderId: orderData.orderId },
    });

    return orderData;
  } catch (error) {
    logger.error('createOrder error:', error);
    throw error;
  }
}

/**
 * Create pending Bookings + a single Razorpay order from marketplace CartItems
 */
async function createCartOrder({ items, tripId, userId }) {
  const normalizedTripId = tripId ? String(tripId).trim() : null;
  const totalAmount = items.reduce((sum, item) => sum + Number(item.price || 0), 0);
  if (totalAmount <= 0) {
    return { status: 'NO_PAYMENT_REQUIRED' };
  }

  const prefix = normalizedTripId ? normalizedTripId.substring(0, 8) : 'cart';
  const orderData = await createRazorpayBookingOrder(totalAmount, `cart_${prefix}_${Date.now()}`);

  const bookings = await prisma.$transaction(async (tx) => {
    const created = [];
    for (const item of items) {
      const booking = await tx.booking.create({
        data: {
          userId,
          tripId: normalizedTripId,
          type: item.type || 'ACTIVITY',
          activityId: item.activityId || null,
          transportListingId: item.transportListingId || null,
          numberOfPersons: item.numberOfPersons || 1,
          scheduledDate: item.scheduledDate || null,
          transportDetails: item.transportDetails || null,
          totalAmount: item.price,
          razorpayOrderId: orderData.orderId,
          status: 'PENDING',
        },
      });
      await tx.bookingStatusLog.create({
        data: {
          bookingId: booking.id,
          toStatus: 'PENDING',
          note: `Created from marketplace cart checkout (${item.type}).`,
        },
      });
      created.push(booking);
    }
    return created;
  });

  return {
    ...orderData,
    bookingIds: bookings.map((b) => b.id),
  };
}

/**
 * Verify Razorpay payment signature
 */
async function verifyPayment(paymentDetails, tripId, userId) {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = paymentDetails || {};

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    throw new Error('Missing payment verification parameters');
  }

  const sign = razorpay_order_id + '|' + razorpay_payment_id;
  const expectedSign = crypto
    .createHmac('sha256', process.env.RAZORPAY_SECRET)
    .update(sign.toString())
    .digest('hex');

  const expectedBuffer = Buffer.from(expectedSign, 'utf8');
  const signatureBuffer = Buffer.from(razorpay_signature, 'utf8');

  const isValidSignature =
    expectedBuffer.length === signatureBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, signatureBuffer);

  const isDevMock =
    process.env.NODE_ENV !== 'production' && razorpay_signature === 'fake_signature';

  if (isValidSignature || isDevMock) {
    const normalizedTripId = tripId ? String(tripId).trim() : null;

    await prisma.$transaction(async (tx) => {
      await tx.booking.updateMany({
        where: {
          userId,
          razorpayOrderId: razorpay_order_id,
          ...(normalizedTripId ? { tripId: normalizedTripId } : {}),
        },
        data: {
          status: 'PAID',
          razorpayPaymentId: razorpay_payment_id,
        },
      });

      // Clear purchased items from cart for this user/trip scope
      await tx.cartItem.deleteMany({
        where: {
          userId,
          tripId: normalizedTripId,
        },
      });

      if (normalizedTripId) {
        const trip = await tx.trip.findUnique({
          where: { id: normalizedTripId },
          select: { status: true },
        });
        if (trip && ['DRAFT', 'PLANNED'].includes(trip.status)) {
          await tx.trip.update({
            where: { id: normalizedTripId },
            data: { status: 'CONFIRMED' },
          });
        }
      }
    });

    return { status: 'SUCCESS' };
  }

  throw new Error('Invalid signature');
}

module.exports = {
  createOrder,
  createCartOrder,
  verifyPayment,
};
