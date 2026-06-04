require('dotenv').config();
const prisma = require('../src/config/database');
const { askDoubt } = require('../src/controllers/ai.controller');

async function testAskDoubt() {
  console.log('========================================================');
  console.log('🧪 TESTING ASK DOUBT AI CONTROLLER');
  console.log('========================================================\n');

  try {
    // 1. Fetch a real spot from DB
    const spot = await prisma.travelSpot.findFirst();
    if (!spot) {
      console.warn('⚠️ No travel spot found in DB. Skipping spot doubt test.');
    } else {
      console.log(`📍 Found Spot: "${spot.name}" (ID: ${spot.id})`);
      
      const reqMock = {
        body: {
          itemId: spot.id,
          itemType: 'spot',
          message: 'What is the best time to visit and is there any entry fee?',
          history: [
            { sender: 'user', text: 'Hi, I have a doubt.' },
            { sender: 'ai', text: `Sure! Ask me anything about ${spot.name}.` }
          ]
        },
        user: { userId: 'test-user-doubt-spot' }
      };

      const resMock = {
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(data) {
          this.jsonData = data;
          return this;
        }
      };

      console.log('⏳ Sending doubt query for spot to Groq...');
      await askDoubt(reqMock, resMock);

      console.log(`📡 Response Status: ${resMock.statusCode}`);
      console.log('💬 Response Data:', JSON.stringify(resMock.jsonData, null, 2));
      console.log('--------------------------------------------------------\n');
    }

    // 2. Fetch a real activity from DB
    const activity = await prisma.activity.findFirst();
    if (!activity) {
      console.warn('⚠️ No activity found in DB. Skipping activity doubt test.');
    } else {
      console.log(`📍 Found Activity: "${activity.title || activity.name}" (ID: ${activity.id})`);
      
      const reqMock = {
        body: {
          itemId: activity.id,
          itemType: 'activity',
          message: 'Are safety gears included in the price and what should I wear?',
          history: []
        },
        user: { userId: 'test-user-doubt-activity' }
      };

      const resMock = {
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(data) {
          this.jsonData = data;
          return this;
        }
      };

      console.log('⏳ Sending doubt query for activity to Groq...');
      await askDoubt(reqMock, resMock);

      console.log(`📡 Response Status: ${resMock.statusCode}`);
      console.log('💬 Response Data:', JSON.stringify(resMock.jsonData, null, 2));
      console.log('--------------------------------------------------------\n');
    }

    // 3. Fetch a real trip from DB
    const trip = await prisma.trip.findFirst();
    if (!trip) {
      console.warn('⚠️ No trip found in DB. Skipping trip doubt test.');
    } else {
      console.log(`📍 Found Trip: "${trip.title}" (ID: ${trip.id})`);
      
      const reqMock = {
        body: {
          itemId: trip.id,
          itemType: 'trip',
          message: 'Can you summarize what I am doing each day of my trip?',
          history: []
        },
        user: { userId: 'test-user-doubt-trip' }
      };

      const resMock = {
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(data) {
          this.jsonData = data;
          return this;
        }
      };

      console.log('⏳ Sending doubt query for trip to Groq...');
      await askDoubt(reqMock, resMock);

      console.log(`📡 Response Status: ${resMock.statusCode}`);
      console.log('💬 Response Data:', JSON.stringify(resMock.jsonData, null, 2));
      console.log('--------------------------------------------------------\n');
    }

  } catch (error) {
    console.error('❌ Test failed with error:', error);
  } finally {
    await prisma.$disconnect();
  }
}

testAskDoubt();
