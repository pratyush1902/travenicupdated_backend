const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { getDayBalance } = require('./src/controllers/itinerary.controller');

async function verify() {
  const mockDayId = '4893a22e-919b-48e0-866c-31cb25bca130';
  
  const req = { params: { dayId: mockDayId } };
  const res = {
    status: function(code) {
      this.statusCode = code;
      return this;
    },
    json: function(data) {
      console.log('Response Code:', this.statusCode || 200);
      console.log('Response Data:', JSON.stringify(data, null, 2));
    }
  };

  try {
    await getDayBalance(req, res);
  } catch (err) {
    console.error('Test Failed:', err);
  } finally {
    await prisma.$disconnect();
  }
}

verify();
