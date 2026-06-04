const cron = require('node-cron');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { sendWhatsAppMessage } = require('./whatsapp.service');
const { sendItineraryNotificationEmail } = require('../utils/email');
const { getVirtualGuideAdvice } = require('./ai.service');
const logger = require('../utils/logger');

/**
 * Initializes the notification scheduler.
 * Scans for upcoming itinerary events every minute.
 */
function initNotificationScheduler() {
  // Run every minute
  cron.schedule('* * * * *', async () => {
    try {
      const now = new Date();
      const todayStr = now.toISOString().split('T')[0];
      const currentHourMinutes = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      
      // Calculate time 15 minutes from now
      const futureTime = new Date(now.getTime() + 15 * 60000);
      const futureHourMinutes = `${String(futureTime.getHours()).padStart(2, '0')}:${String(futureTime.getMinutes()).padStart(2, '0')}`;

      logger.info(`[Scheduler] Scanning for events between ${currentHourMinutes} and ${futureHourMinutes}`);

      // 1. Find ONGOING trips
      const ongoingTrips = await prisma.trip.findMany({
        where: { status: 'ONGOING' },
        include: { 
          user: true,
          itineraryDays: {
            where: { date: { gte: new Date(todayStr + 'T00:00:00Z'), lte: new Date(todayStr + 'T23:59:59Z') } },
            include: {
              newSlots: {
                include: {
                  blocks: {
                    where: { 
                      whatsappNotified: false,
                      startTime: { lte: futureHourMinutes, gte: currentHourMinutes }
                    }
                  }
                }
              }
            }
          }
        }
      });

      for (const trip of ongoingTrips) {
        const user = trip.user;
        if (!user || !user.phone) continue;

        for (const day of trip.itineraryDays) {
          for (const slot of day.newSlots) {
            for (const block of slot.blocks) {
              let message = '';
              let aiData = { advice: '', packingTip: '' };

              // Fetch AI advice for spots and activities
              if (block.blockType === 'SPOT' || block.blockType === 'ACTIVITY') {
                try {
                  aiData = await getVirtualGuideAdvice({
                    spotName: block.title,
                    spotDescription: block.description || '',
                    travelerCount: trip.travelerCount,
                    travelStyle: trip.travelStyle
                  });
                } catch (e) {
                  logger.error('Failed to fetch AI advice for notification:', e);
                }
              }

              if (block.blockType === 'SPOT') {
                message = `📍 Travenic Guide: Your visit to "${block.title}" starts at ${block.startTime}. ${aiData.advice} 🎒 Don't forget: ${aiData.packingTip}`;
              } else if (block.blockType === 'TRAVEL') {
                message = `🚗 Travenic Guide: Time to head to your next destination. Departure scheduled at ${block.startTime}. Safe travels!`;
              } else if (block.blockType === 'ACTIVITY') {
                message = `🌟 Travenic Guide: Ready for "${block.title}"? Your activity starts at ${block.startTime}. ${aiData.advice} 🎒 Pack: ${aiData.packingTip}`;
              }

              if (message) {
                // 1. Send WhatsApp
                const waSuccess = await sendWhatsAppMessage(user.phone, message);
                
                // 2. Send Email
                const emailSuccess = await sendItineraryNotificationEmail(user.email, {
                  title: block.title,
                  time: block.startTime,
                  type: block.blockType,
                  description: aiData.advice || block.description
                });

                if (waSuccess || emailSuccess) {
                  await prisma.block.update({
                    where: { id: block.id },
                    data: { whatsappNotified: true }
                  });
                }
              }
            }
          }
        }
      }
    } catch (error) {
      logger.error('[Scheduler] Error in notification cycle:', error);
    }
  });

  logger.info('[Scheduler] WhatsApp Notification Scheduler started.');
}

module.exports = {
  initNotificationScheduler
};
