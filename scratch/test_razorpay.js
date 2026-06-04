const axios = require('axios');

async function test() {
  try {
    // We need a token. I'll try to find one from the database or just use a dummy one if I can.
    // Actually, I'll just check the backend logs if I can.
    // Since I can't tail logs easily, I'll use the check_quotas script to just try creating a Razorpay order directly.
    const Razorpay = require('razorpay');
    const razorpay = new Razorpay({
      key_id: 'rzp_test_fLjLz0BJbniTcg',
      key_secret: 'HMH8LcIUzREvgQDEdMrpS2X6',
    });

    console.log('Testing Razorpay order creation...');
    const order = await razorpay.orders.create({
      amount: 19900,
      currency: 'INR',
      receipt: 'test_receipt',
    });
    console.log('Success!', order.id);
  } catch (err) {
    console.error('Razorpay Error:', err);
  }
  process.exit(0);
}

test();
