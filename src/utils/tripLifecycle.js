const prisma = require('../config/database');
const logger = require('./logger');

function getStartOfToday(now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
}

function isTripExpired(trip, now = new Date()) {
  if (!trip?.endDate) return false;
  const end = new Date(trip.endDate);
  if (Number.isNaN(end.getTime())) return false;
  return end.getTime() < getStartOfToday(now).getTime();
}

/**
 * Transitions ONGOING trips whose endDate is before today to COMPLETED.
 * Safe and idempotent; optionally scoped to a specific user (owner or member).
 */
async function syncExpiredTrips({ userId } = {}) {
  try {
    const todayStart = getStartOfToday();
    const where = {
      status: 'ONGOING',
      endDate: { lt: todayStart },
    };

    if (userId) {
      where.OR = [
        { userId },
        { members: { some: { userId } } },
      ];
    }

    const expiredTrips = await prisma.trip.findMany({
      where,
      select: { id: true },
    });
    if (expiredTrips.length === 0) return 0;

    const expiredIds = expiredTrips.map((t) => t.id);

    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.trip.updateMany({
        where: { id: { in: expiredIds } },
        data: { status: 'COMPLETED' },
      });
      await tx.tripLiveLocation.deleteMany({
        where: { tripId: { in: expiredIds } },
      });
      return updated;
    });

    if (result.count > 0) {
      logger.info(`[Lifecycle] Auto-completed ${result.count} expired ONGOING trip(s) and cleared live location.`);
    }
    return result.count;
  } catch (err) {
    logger.warn(`[Lifecycle] syncExpiredTrips failed: ${err.message}`);
    return 0;
  }
}

module.exports = {
  getStartOfToday,
  isTripExpired,
  syncExpiredTrips,
};
