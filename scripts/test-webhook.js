const axios = require('axios');
const crypto = require('crypto');

// Configuration
const API_URL = 'http://localhost:5000/payment/webhook';
const WEBHOOK_SECRET = 'your_webhook_secret_here'; // Must match .env

const payload = {
  event: 'payment.captured',
  payload: {
    payment: {
      entity: {
        id: 'pay_test_payment_id',
        order_id: 'order_test_order_id', // Update this with a real order ID from create-order API
        amount: 10000,
        currency: 'INR',
        status: 'captured'
      }
    }
  }
};

const signature = crypto
  .createHmac('sha256', WEBHOOK_SECRET)
  .update(JSON.stringify(payload))
  .digest('hex');

async function testWebhook() {
  try {
    const response = await axios.post(API_URL, payload, {
      headers: {
        'x-razorpay-signature': signature,
        'Content-Type': 'application/json'
      }
    });
    console.log('Webhook Response:', response.data);
  } catch (error) {
    console.error('Webhook Error:', error.response ? error.response.data : error.message);
  }
}

testWebhook();
