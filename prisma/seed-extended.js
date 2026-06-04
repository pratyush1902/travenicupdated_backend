const prisma = require('../src/config/database');

async function seed() {
  console.log('🌱 Seeding Extended Travenic database...\n');

  // ===================== STATE: RAJASTHAN =====================
  const rajasthan = await prisma.state.create({
    data: {
      name: 'Rajasthan',
      code: 'RJ',
      description: 'The Land of Kings — famous for its majestic forts, palaces, vibrant culture, and the Thar Desert.',
      imageUrl: 'https://images.unsplash.com/photo-1524230507669-5ff97982bb5e?w=800&q=80',
    },
  });
  console.log('✅ State:', rajasthan.name);

  const jaipur = await prisma.destination.create({
    data: {
      name: 'Jaipur',
      description: 'The Pink City — known for its stunning architecture including Hawa Mahal, Amer Fort, and City Palace.',
      stateId: rajasthan.id,
    },
  });

  const udaipur = await prisma.destination.create({
    data: {
      name: 'Udaipur',
      description: 'The City of Lakes — often called the Venice of the East, famous for its romantic setting and palaces.',
      stateId: rajasthan.id,
    },
  });

  // --- Jaipur Spots ---
  const amerFort = await prisma.travelSpot.create({
    data: {
      name: 'Amer Fort',
      description: 'A magnificent fort built with red sandstone and marble, known for its artistic Hindu style elements.',
      latitude: 26.9855,
      longitude: 75.8513,
      durationMinutes: 180,
      bestTimeToVisit: 'October - March',
      destinationId: jaipur.id,
    },
  });

  const hawaMahal = await prisma.travelSpot.create({
    data: {
      name: 'Hawa Mahal',
      description: 'The Palace of Winds — a high screen wall built so the women of the royal household could observe street festivals.',
      latitude: 26.9239,
      longitude: 75.8267,
      durationMinutes: 60,
      bestTimeToVisit: 'October - March',
      destinationId: jaipur.id,
    },
  });

  // --- Udaipur Spots ---
  const cityPalace = await prisma.travelSpot.create({
    data: {
      name: 'City Palace',
      description: 'A palace complex situated in the city of Udaipur, built over nearly 400 years.',
      latitude: 24.5764,
      longitude: 73.6835,
      durationMinutes: 150,
      bestTimeToVisit: 'October - March',
      destinationId: udaipur.id,
    },
  });

  const lakePichola = await prisma.travelSpot.create({
    data: {
      name: 'Lake Pichola',
      description: 'An artificial fresh water lake, created in the year 1362 AD, named after the nearby Picholi village.',
      latitude: 24.5714,
      longitude: 73.6730,
      durationMinutes: 90,
      bestTimeToVisit: 'October - March',
      destinationId: udaipur.id,
    },
  });

  // ===================== STATE: KERALA =====================
  const kerala = await prisma.state.create({
    data: {
      name: 'Kerala',
      code: 'KL',
      description: 'God\'s Own Country — famous for its backwaters, palm-fringed beaches, and hill stations.',
      imageUrl: 'https://images.unsplash.com/photo-1602216056096-3b40cc0c9944?w=800&q=80',
    },
  });
  console.log('✅ State:', kerala.name);

  const munnar = await prisma.destination.create({
    data: {
      name: 'Munnar',
      description: 'A town in the Western Ghats mountain range, famous for its sprawling tea plantations and hills.',
      stateId: kerala.id,
    },
  });

  const alleppey = await prisma.destination.create({
    data: {
      name: 'Alleppey',
      description: 'Famous for its houseboat cruises that pass through the serene backwaters.',
      stateId: kerala.id,
    },
  });

  // --- Munnar Spots ---
  const teaGardens = await prisma.travelSpot.create({
    data: {
      name: 'Munnar Tea Gardens',
      description: 'Lush green tea estates spread over rolling hills as far as the eye can see.',
      latitude: 10.0889,
      longitude: 77.0595,
      durationMinutes: 120,
      bestTimeToVisit: 'August - March',
      destinationId: munnar.id,
    },
  });

  // --- Alleppey Spots ---
  const backwaters = await prisma.travelSpot.create({
    data: {
      name: 'Alleppey Backwaters',
      description: 'A network of interconnected canals, rivers, and inlets, best explored on a houseboat.',
      latitude: 9.4981,
      longitude: 76.3388,
      durationMinutes: 240,
      bestTimeToVisit: 'November - February',
      destinationId: alleppey.id,
    },
  });

  console.log('✅ Destinations & Spots created for Rajasthan and Kerala.');

  // ===================== ACTIVITIES =====================
  await prisma.activity.create({
    data: { title: 'Elephant Ride', description: 'Experience a royal elephant ride up to Amer Fort.', pricePerPerson: 1000, isBookable: true, travelSpotId: amerFort.id },
  });
  await prisma.activity.create({
    data: { title: 'Boating at Pichola', description: 'Sunset boat ride on the romantic Lake Pichola.', pricePerPerson: 700, isBookable: true, travelSpotId: lakePichola.id },
  });
  await prisma.activity.create({
    data: { title: 'Houseboat Stay', description: 'Full day and night stay on a traditional Keralite houseboat.', pricePerPerson: 5000, isBookable: true, travelSpotId: backwaters.id },
  });

  console.log('✅ New Activities created.');

  // ===================== TRAVEL ROUTES =====================
  await prisma.travelRoute.create({
    data: { fromSpotId: amerFort.id, toSpotId: hawaMahal.id, distanceKm: 8.5, travelTimeMinutes: 25, travelMode: 'car' },
  });
  await prisma.travelRoute.create({
    data: { fromSpotId: cityPalace.id, toSpotId: lakePichola.id, distanceKm: 1.0, travelTimeMinutes: 5, travelMode: 'car' },
  });

  console.log('✅ New Travel Routes created.');
  console.log('\n🎉 Extended Seed completed successfully!\n');
}

seed()
  .catch((e) => {
    console.error('❌ Extended Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
