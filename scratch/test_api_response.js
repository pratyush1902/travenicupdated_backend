require('dotenv').config();
const { getUserBookings } = require('../src/controllers/booking.controller');

async function run() {
  const userId = '8298cf71-1656-45e0-9f40-c8f0e712f2d9';

  const req = {
    user: { userId }
  };

  const res = {
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      console.log('GET BOOKINGS RESPONSE DETAILS:');
      if (!data.bookings || data.bookings.length === 0) {
        console.log('No bookings found.');
      } else {
        data.bookings.forEach((b, i) => {
          console.log(`Booking #${i + 1}:`);
          console.log(`  ID: ${b.id}`);
          console.log(`  Type: ${b.type}`);
          console.log(`  Status: ${b.status}`);
          console.log(`  Activity: ${b.activity ? JSON.stringify(b.activity) : 'null'}`);
          console.log(`  Trip: ${b.trip ? JSON.stringify(b.trip) : 'null'}`);
          console.log(`  TripTransport: ${b.tripTransport ? JSON.stringify(b.tripTransport) : 'null'}`);
        });
      }
    }
  };

  console.log('Fetching user bookings...');
  try {
    await getUserBookings(req, res);
  } catch (err) {
    console.error('Failed to execute getUserBookings:', err);
  }

  process.exit(0);
}

run();
