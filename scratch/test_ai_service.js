require('dotenv').config({ path: 'd:/TravenicV1/travenic-backend/.env' });
const { generateSmartItinerary, generateItineraryStream } = require('../src/services/ai.service');

async function run() {
  console.log('--- Testing Optimized AI Service ---');
  const dummySpots = [
    { id: 'spot-1', name: 'Taj Mahal', type: 'Monument', visitDurationMinutes: 120, recommendedVisitSlot: 'morning', priorityScore: 10, destinationId: 'dest-1' },
    { id: 'spot-2', name: 'Agra Fort', type: 'Fort', visitDurationMinutes: 90, recommendedVisitSlot: 'afternoon', priorityScore: 8, destinationId: 'dest-1' },
    { id: 'spot-3', name: 'Mehtab Bagh', type: 'Garden', visitDurationMinutes: 60, recommendedVisitSlot: 'evening', priorityScore: 7, destinationId: 'dest-1' }
  ];

  console.log('\n1. Testing generateSmartItinerary (Caching and Persona Check)...');
  try {
    const result = await generateSmartItinerary({
      tripLength: 1,
      travelStyle: 'Balanced',
      travelType: 'Adventure',
      spots: dummySpots,
      startDate: '2026-12-15',
      travelerCount: 1
    });
    console.log('SUCCESS! Itinerary theme:', result.itinerary[0]?.theme);
    console.log('Packing tips:', result.packingTips);
    console.log('Budget per day:', result.budgetEstimate?.perPersonPerDay);
  } catch (error) {
    console.error('generateSmartItinerary failed:', error);
  }

  console.log('\n2. Testing generateItineraryStream (Real Streaming Check)...');
  try {
    let streamOutput = '';
    const result = await generateItineraryStream({
      tripLength: 1,
      travelStyle: 'Balanced',
      travelType: 'Adventure',
      spots: dummySpots,
      startDate: '2026-12-15',
      travelerCount: 1,
      isMultiDest: false
    }, (chunk) => {
      streamOutput += chunk;
      process.stdout.write(chunk); // Print streaming chunks in real time!
    });
    
    console.log('\n\nStream Finished.');
    console.log('SUCCESS! Stream response parsed correctly.');
    console.log('Theme:', result.itinerary[0]?.theme);
  } catch (error) {
    console.error('generateItineraryStream failed:', error);
  }
}

run();
