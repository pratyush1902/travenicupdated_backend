const prisma = require('../config/database');
const logger = require('../utils/logger');
const { stripCoordinates, sanitizeErrorMessage } = require('../utils/redactCoordinates');

/**
 * Record a coordinate-free analytics event.
 */
async function trackEvent({ userId = null, tripId = null, eventType, metadata = {} }) {
  if (!eventType) return null;
  try {
    const safeMetadata = stripCoordinates(metadata && typeof metadata === 'object' ? metadata : {});
    return await prisma.analyticsEvent.create({
      data: {
        userId: userId || null,
        tripId: tripId || null,
        eventType: String(eventType).slice(0, 60),
        metadata: safeMetadata,
      },
    });
  } catch (err) {
    logger.warn(`[Analytics] Failed to record ${eventType}: ${sanitizeErrorMessage(err)}`);
    return null;
  }
}

module.exports = {
  stripCoordinates,
  trackEvent,
};
