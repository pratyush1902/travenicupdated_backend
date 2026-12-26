const cron = require('node-cron');
const logger = require('../utils/logger');
const vtm = require('./vtm.service');
const { purgeExpiredTripLiveLocations } = require('./location.service');

/**
 * VTM scheduler — three cycles, each deliberately sparse:
 * - Block reminders every 5 min (dedupe makes repeats no-ops)
 * - Morning brief once at 07:00
 * - Trip lifecycle (starts-tomorrow / ends-today) at 18:00
 * All delivery passes through the VTM anti-spam gates (dedupe, daily cap,
 * quiet hours, channel policy) in vtm.service.js.
 */
function initNotificationScheduler() {
  cron.schedule('*/5 * * * *', async () => {
    try {
      const sent = await vtm.runBlockReminders();
      if (sent.length) logger.info(`[Scheduler] Block reminders sent: ${sent.length}`);
    } catch (error) {
      logger.error('[Scheduler] Block reminder cycle failed:', error);
    }
  });

  cron.schedule('0 7 * * *', async () => {
    try {
      const sent = await vtm.runMorningBriefs();
      logger.info(`[Scheduler] Morning briefs sent: ${sent.length}`);
    } catch (error) {
      logger.error('[Scheduler] Morning brief cycle failed:', error);
    }
  });

  cron.schedule('0 18 * * *', async () => {
    try {
      const sent = await vtm.runTripLifecycle();
      logger.info(`[Scheduler] Trip lifecycle notifications sent: ${sent.length}`);
    } catch (error) {
      logger.error('[Scheduler] Trip lifecycle cycle failed:', error);
    }
  });

  cron.schedule('30 20 * * *', async () => {
    try {
      const sent = await vtm.runEveningWraps();
      logger.info(`[Scheduler] Evening wraps sent: ${sent.length}`);
    } catch (error) {
      logger.error('[Scheduler] Evening wrap cycle failed:', error);
    }
  });

  cron.schedule('*/15 * * * *', async () => {
    try {
      const sent = await vtm.runBookingAlerts();
      if (sent.length) logger.info(`[Scheduler] Booking alerts sent: ${sent.length}`);
    } catch (error) {
      logger.error('[Scheduler] Booking alert cycle failed:', error);
    }
  });

  cron.schedule('0 * * * *', async () => {
    try {
      const purged = await purgeExpiredTripLiveLocations();
      if (purged > 0) logger.info(`[Scheduler] Purged ${purged} TripLiveLocation row(s) older than 24h.`);
    } catch (error) {
      logger.error('[Scheduler] Live location retention cleanup failed:', error);
    }
  });

  // Also run once shortly after server startup so stale 24h+ rows do not survive restarts
  purgeExpiredTripLiveLocations()
    .then((purged) => {
      if (purged > 0) logger.info(`[Scheduler] Startup purge cleared ${purged} stale TripLiveLocation row(s).`);
    })
    .catch((error) => {
      logger.warn('[Scheduler] Startup live location purge failed:', error.message);
    });

  logger.info('[Scheduler] VTM notification scheduler started (reminders 5min, bookings 15min, brief 07:00, lifecycle 18:00, wrap 20:30, location retention hourly).');
}

module.exports = {
  initNotificationScheduler
};
