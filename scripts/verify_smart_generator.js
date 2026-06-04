const { PrismaClient } = require('@prisma/client');
const { generateSmartItinerary } = require('../src/services/itineraryGenerator');
const prisma = new PrismaClient();

async function main() {
  console.log('🧪 Testing Smart Itinerary Generator with 3 Destinations...');

  // 1. Setup User
  const user = await prisma.user.upsert({
    where: { email: 'tester@travenic.com' },
    update: {},
    create: {
      fullName: 'Test User',
      email: 'tester@travenic.com',
      passwordHash: 'dummy',
    }
  });

  // 2. Setup State & Destinations
  const state = await prisma.state.upsert({
    where: { name: 'Uttarakhand' },
    update: {},
    create: { name: 'Uttarakhand', code: 'UK', description: 'Land of Gods' }
  });

  const destNames = ['Rishikesh', 'Haridwar', 'Dehradun'];
  const destinations = [];
  for (const name of destNames) {
    const dest = await prisma.destination.upsert({
      where: { name_stateId: { name, stateId: state.id } },
      update: {},
      create: { name, slug: name.toLowerCase() + '-' + Date.now(), stateId: state.id }
    });
    destinations.push(dest);
  }

  // 3. Setup Travel Spots (at least 3)
  for (const dest of destinations) {
    await prisma.travelSpot.create({
      data: {
        name: `Spot in ${dest.name}`,
        slug: `spot-${dest.name.toLowerCase()}-${Date.now()}`,
        latitude: 30.0 + Math.random(),
        longitude: 78.0 + Math.random(),
        destinationId: dest.id,
        priorityScore: Math.floor(Math.random() * 10) + 1
      }
    });
  }

  // 4. Create Trip
  const trip = await prisma.trip.create({
    data: {
      title: '3-City Spiritual Tour',
      startDate: new Date(),
      endDate: new Date(Date.now() + 86400000 * 2), // 3 days
      userId: user.id,
      destinationId: destinations[0].id,
      destinations: {
        create: destinations.map((d, i) => ({ destinationId: d.id, orderIndex: i }))
      }
    }
  });

  console.log(`✅ Created Trip: ${trip.title} (${trip.id})`);

  // 5. Trigger Generator
  console.log('⏳ Generating itinerary...');
  const itinerary = await generateSmartItinerary(trip.id);

  console.log('✅ Itinerary Generated!');
  console.log('Days:', itinerary.length);

  itinerary.forEach(day => {
    console.log(`\n📅 Day ${day.dayNumber}`);
    day.slots.forEach(slot => {
      console.log(`  🕒 ${slot.slotType}`);
      slot.spots.forEach(is => {
        console.log(`    📍 ${is.spot.name} (Travel: ${is.travelMinutesFromPrevious}m)`);
      });
    });
  });

  console.log('\n✨ Test Successful!');
}

main()
  .catch(e => {
    console.error('❌ Test Failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
