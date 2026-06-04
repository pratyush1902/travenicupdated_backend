const axios = require('axios');
const logger = require('../utils/logger');

// Placeholder for WhatsApp API credentials
const WHATSAPP_API_URL = process.env.WHATSAPP_API_URL;
const WHATSAPP_AUTH_TOKEN = process.env.WHATSAPP_AUTH_TOKEN;

/**
 * Sends a WhatsApp message to a user.
 * @param {string} phone - User's phone number in international format (e.g., +91XXXXXXXXXX)
 * @param {string} message - The message content
 */
async function sendWhatsAppMessage(phone, message) {
  if (!phone) {
    logger.warn('WhatsApp skip: No phone number provided');
    return;
  }

  // Ensure phone has + prefix
  const formattedPhone = phone.startsWith('+') ? phone : `+${phone}`;

  logger.info(`[WhatsApp] Sending to ${formattedPhone}: ${message}`);

  // In a real implementation, you would call your WhatsApp API provider here
  /*
  try {
    await axios.post(WHATSAPP_API_URL, {
      to: formattedPhone,
      message: message
    }, {
      headers: { 'Authorization': `Bearer ${WHATSAPP_AUTH_TOKEN}` }
    });
  } catch (error) {
    logger.error('[WhatsApp] Failed to send message:', error.response?.data || error.message);
  }
  */
  
  return true;
}

module.exports = {
  sendWhatsAppMessage
};
