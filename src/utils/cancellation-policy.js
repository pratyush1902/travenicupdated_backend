/**
 * Travenic Cancellation Policy Engine
 * 
 * ACTIVITY BOOKINGS:
 *   - Cancelled within 1 hour of booking:   100% refund (grace period)
 *   - 72+ hours before scheduled date:       100% refund
 *   - 24–72 hours before scheduled date:      50% refund
 *   - Less than 24 hours before scheduled:     0% refund (no refund)
 *   - No scheduled date set:                 100% refund
 * 
 * TRANSPORT BOOKINGS:
 *   - Cancelled within 1 hour of booking:   100% refund (grace period)
 *   - 48+ hours before pickup:              100% refund
 *   - 24–48 hours before pickup:             50% refund
 *   - Less than 24 hours before pickup:       0% refund
 *   - No scheduled date set:                100% refund
 */

const POLICIES = {
  ACTIVITY: {
    graceWindowMs: 1 * 60 * 60 * 1000,  // 1 hour after booking
    tiers: [
      { hoursBeforeEvent: 72, refundPercent: 100 },
      { hoursBeforeEvent: 24, refundPercent: 50 },
      { hoursBeforeEvent: 0,  refundPercent: 0 },
    ]
  },
  TRANSPORT: {
    graceWindowMs: 1 * 60 * 60 * 1000,  // 1 hour after booking
    tiers: [
      { hoursBeforeEvent: 48, refundPercent: 100 },
      { hoursBeforeEvent: 24, refundPercent: 50 },
      { hoursBeforeEvent: 0,  refundPercent: 0 },
    ]
  }
};

/**
 * Calculate the refund details for a booking cancellation
 * @param {Object} booking - The booking record from DB
 * @returns {{ refundPercent: number, refundAmount: number, policyReason: string }}
 */
function calculateRefund(booking) {
  const now = new Date();
  const bookingCreatedAt = new Date(booking.createdAt);
  const policy = POLICIES[booking.type] || POLICIES.ACTIVITY;
  
  // If booking was never paid, no refund needed
  if (booking.status !== 'PAID' && booking.status !== 'CONFIRMED') {
    return {
      refundPercent: 0,
      refundAmount: 0,
      policyReason: 'Booking was not in a paid state — no refund applicable.'
    };
  }

  // Grace period: full refund if cancelled within 1 hour of booking
  const timeSinceBooking = now.getTime() - bookingCreatedAt.getTime();
  if (timeSinceBooking <= policy.graceWindowMs) {
    return {
      refundPercent: 100,
      refundAmount: booking.totalAmount,
      policyReason: 'Cancelled within 1-hour grace period. Full refund.'
    };
  }

  // If no scheduled date, give full refund
  if (!booking.scheduledDate) {
    return {
      refundPercent: 100,
      refundAmount: booking.totalAmount,
      policyReason: 'No scheduled date set. Full refund.'
    };
  }

  // Calculate hours until the event
  const scheduledDate = new Date(booking.scheduledDate);
  const hoursUntilEvent = (scheduledDate.getTime() - now.getTime()) / (1000 * 60 * 60);

  // If event has already passed
  if (hoursUntilEvent <= 0) {
    return {
      refundPercent: 0,
      refundAmount: 0,
      policyReason: 'Event has already passed. No refund available.'
    };
  }

  // Walk through tiers (sorted highest hours first)
  for (const tier of policy.tiers) {
    if (hoursUntilEvent >= tier.hoursBeforeEvent) {
      const refundAmount = Math.round((booking.totalAmount * tier.refundPercent) / 100 * 100) / 100;
      const hoursLabel = tier.hoursBeforeEvent > 0 ? `${tier.hoursBeforeEvent}+ hours` : 'less than 24 hours';
      return {
        refundPercent: tier.refundPercent,
        refundAmount,
        policyReason: `Cancelled ${hoursLabel} before event. ${tier.refundPercent}% refund.`
      };
    }
  }

  // Fallback: no refund
  return {
    refundPercent: 0,
    refundAmount: 0,
    policyReason: 'No applicable refund policy found.'
  };
}

/**
 * Get the cancellation policy description for display to users
 * @param {string} bookingType - 'ACTIVITY' or 'TRANSPORT'
 * @returns {Array<{ window: string, refund: string }>}
 */
function getPolicyDescription(bookingType = 'ACTIVITY') {
  if (bookingType === 'TRANSPORT') {
    return [
      { window: 'Within 1 hour of booking', refund: '100% refund', highlight: true },
      { window: '48+ hours before pickup', refund: '100% refund', highlight: false },
      { window: '24-48 hours before pickup', refund: '50% refund', highlight: false },
      { window: 'Less than 24 hours', refund: 'No refund', highlight: false },
    ];
  }
  return [
    { window: 'Within 1 hour of booking', refund: '100% refund', highlight: true },
    { window: '72+ hours before event', refund: '100% refund', highlight: false },
    { window: '24-72 hours before event', refund: '50% refund', highlight: false },
    { window: 'Less than 24 hours', refund: 'No refund', highlight: false },
  ];
}

module.exports = { calculateRefund, getPolicyDescription, POLICIES };
