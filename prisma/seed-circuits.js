const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding Circuits, Stops, Recommended Durations, and Seasonal Info...');

  // 1. Clean existing circuit-related tables
  console.log('🧹 Cleaning old circuit data...');
  await prisma.seasonalInfo.deleteMany();
  await prisma.circuitStop.deleteMany();
  await prisma.recommendedStayDuration.deleteMany();
  await prisma.circuit.deleteMany();

  // 2. Fetch States & Destinations
  console.log('🔍 Finding States & Destinations...');
  const meghalaya = await prisma.state.findUnique({ where: { name: 'Meghalaya' } });
  const rajasthan = await prisma.state.findUnique({ where: { name: 'Rajasthan' } });

  if (!meghalaya || !rajasthan) {
    console.error('❌ States not found. Please run the base seed first: npm run seed');
    process.exit(1);
  }

  const shillong = await prisma.destination.findFirst({ where: { slug: 'shillong' } });
  const cherrapunji = await prisma.destination.findFirst({ where: { slug: 'cherrapunji' } });
  const jaipur = await prisma.destination.findFirst({ where: { slug: 'jaipur' } });

  if (!shillong || !cherrapunji || !jaipur) {
    console.error('❌ Base destinations not found. Please run base seed first.');
    process.exit(1);
  }

  // Create Udaipur under Rajasthan if it doesn't exist
  let udaipur = await prisma.destination.findFirst({ where: { slug: 'udaipur' } });
  if (!udaipur) {
    console.log('🏯 Creating Udaipur destination under Rajasthan...');
    udaipur = await prisma.destination.create({
      data: {
        name: 'Udaipur',
        slug: 'udaipur',
        stateId: rajasthan.id,
        description: 'The City of Lakes — a romantic destination known for its stunning palaces, serene lakes, and the scenic Aravalli hills.',
        heroImage: 'https://images.unsplash.com/photo-1590050752117-23a9d7fc2173?w=1200&q=85',
        avgDays: 3,
        priorityScore: 9,
        type: 'city'
      }
    });

    // Create some spots for Udaipur so it is fully populated
    await prisma.travelSpot.createMany({
      data: [
        {
          name: 'Lake Pichola',
          slug: 'lake-pichola',
          latitude: 24.5764,
          longitude: 73.6793,
          destinationId: udaipur.id,
          description: 'A scenic artificial freshwater lake, famous for its picturesque views and boat rides around the Lake Palace.',
          imageUrl: 'https://images.unsplash.com/photo-1590050752117-23a9d7fc2173?w=800&q=80',
          visitDurationMinutes: 90,
          type: 'lake',
          tags: ['lake', 'scenic', 'nature', 'boating']
        },
        {
          name: 'Udaipur City Palace',
          slug: 'udaipur-city-palace',
          latitude: 24.5762,
          longitude: 73.6835,
          destinationId: udaipur.id,
          description: 'A monumental palace complex built over 400 years, showcasing a blend of Rajasthani and Mughal architectural styles.',
          imageUrl: 'https://images.unsplash.com/photo-1602187340333-e1afeb6c3383?w=800&q=80',
          visitDurationMinutes: 120,
          type: 'park',
          tags: ['heritage', 'culture', 'historical', 'museum']
        }
      ]
    });
  }

  // 3. Create Circuits
  console.log('📦 Seeding Circuits...');

  // Circuit 1: Meghalaya Highlands
  const meghalayaCircuit = await prisma.circuit.create({
    data: {
      circuitName: 'East India Highlands (Meghalaya)',
      slug: 'east-india-highlands',
      description: 'Journey through the misty hills of Meghalaya. Discover the cascading waterfalls of Shillong and descend into the deep gorges and magical living root bridges of Cherrapunji.',
      destinationState: 'Meghalaya',
      tags: ['backpacking', 'adventure', 'nature', 'offbeat'],
      difficultyLevel: 'moderate',
      estimatedBudget: 8500.0,
      recommendedDuration: 6,
      bestSeason: 'October to May',
      backpackerScore: 4.9,
      coverImage: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=800&q=80',
      status: 'active',
      isFeatured: true,
      isTrending: true,
      region: 'Northeast India'
    }
  });

  // Circuit 2: Rajasthan Backpacker Trail
  const rajasthanCircuit = await prisma.circuit.create({
    data: {
      circuitName: 'Royal Rajasthan Backpacker Trail',
      slug: 'royal-rajasthan-trail',
      description: 'Immerse yourself in royalty, vibrant culture, and stunning architectural wonders. Experience the bustling bazaars of the Pink City and the peaceful romantic lakes of the City of Lakes.',
      destinationState: 'Rajasthan',
      tags: ['backpacking', 'culture', 'heritage', 'historical'],
      difficultyLevel: 'easy',
      estimatedBudget: 9500.0,
      recommendedDuration: 5,
      bestSeason: 'October to March',
      backpackerScore: 4.7,
      coverImage: 'https://images.unsplash.com/photo-1599661046289-e31897846e41?w=800&q=80',
      status: 'active',
      isFeatured: true,
      isTrending: false,
      region: 'Western India'
    }
  });

  // 4. Create Circuit Stops
  console.log('📍 Seeding Circuit Stops...');

  // Stops for Meghalaya
  await prisma.circuitStop.createMany({
    data: [
      {
        circuitId: meghalayaCircuit.id,
        stopOrder: 1,
        destinationId: shillong.id,
        averageStayTime: '3 days',
        travelTimeToNextStop: 120, // 2 hours to Cherrapunji
        transportOptions: ['shared taxi', 'local bus', 'private cab'],
        weatherSensitivity: 'Moderate (Foggy in winter)',
        recommendedActivities: ['Boating in Umiam Lake', 'Trekking at Laitlum Canyons', 'Evening walk at Police Bazar']
      },
      {
        circuitId: meghalayaCircuit.id,
        stopOrder: 2,
        destinationId: cherrapunji.id,
        averageStayTime: '3 days',
        travelTimeToNextStop: 0, // Last stop
        transportOptions: [],
        weatherSensitivity: 'High (Heavy rainfall in Monsoon can block trails)',
        recommendedActivities: ['Double Decker Living Root Bridge Trek', 'Limestone exploration in Mawsmai Cave', 'Swimming in Wei Sawdong emerald pool']
      }
    ]
  });

  // Stops for Rajasthan
  await prisma.circuitStop.createMany({
    data: [
      {
        circuitId: rajasthanCircuit.id,
        stopOrder: 1,
        destinationId: jaipur.id,
        averageStayTime: '3 days',
        travelTimeToNextStop: 360, // 6 hours to Udaipur by train/bus
        transportOptions: ['express train', 'sleeper bus', 'cab'],
        weatherSensitivity: 'Low (Very hot in summer)',
        recommendedActivities: ['Hawa Mahal photography', 'Amer Fort exploration', 'Stargazing at Nahargarh Fort']
      },
      {
        circuitId: rajasthanCircuit.id,
        stopOrder: 2,
        destinationId: udaipur.id,
        averageStayTime: '2 days',
        travelTimeToNextStop: 0, // Last stop
        transportOptions: [],
        weatherSensitivity: 'Low',
        recommendedActivities: ['Sunset boat cruise on Lake Pichola', 'Udaipur City Palace tour', 'Rooftop dining overlooking Lake Palace']
      }
    ]
  });

  // 5. Create Recommended Stay Durations
  console.log('⏱️ Seeding Recommended Stay Durations...');
  await prisma.recommendedStayDuration.createMany({
    data: [
      { destinationId: shillong.id, durationDays: 3, notes: 'Ideal for exploring local viewpoints, cafes, and neighboring Mawphlang Sacred Grove.' },
      { destinationId: cherrapunji.id, durationDays: 3, notes: 'Provides enough time for the strenuous double-decker living root bridge hike and cave visits.' },
      { destinationId: jaipur.id, durationDays: 3, notes: 'Perfect for heritage palace exploration and shopping in Johari and Bapu Bazaars.' },
      { destinationId: udaipur.id, durationDays: 2, notes: 'Sufficient to cover the main lakes, palaces, and experience a cultural show at Bagore Ki Haveli.' }
    ]
  });

  // 6. Create Seasonal Info
  console.log('🌦️ Seeding Seasonal Infos...');
  await prisma.seasonalInfo.createMany({
    data: [
      {
        circuitId: meghalayaCircuit.id,
        season: 'Monsoon (June to September)',
        status: 'warning',
        warningNote: 'Extremely heavy rainfall. The root bridge trek involves 3000 steps which get very slippery. Waterfalls are at maximum volume but swimming is unsafe.',
        tips: ['Carry heavy-duty rain gear', 'Wear high-grip trekking shoes', 'Hire a local guide for safety']
      },
      {
        circuitId: meghalayaCircuit.id,
        season: 'Winter (October to February)',
        status: 'ideal',
        warningNote: null,
        tips: ['Perfect clear blue skies', 'Ideal for trekking and swimming in emerald pools', 'Carry warm jackets for cold Shillong nights']
      },
      {
        circuitId: rajasthanCircuit.id,
        season: 'Summer (April to June)',
        status: 'avoid',
        warningNote: 'Extreme desert heat with temperatures exceeding 45°C. Outdoor sightseeing during the afternoon is highly discouraged.',
        tips: ['Drink plenty of water and carry ORS', 'Explore forts early morning or post 5 PM']
      },
      {
        circuitId: rajasthanCircuit.id,
        season: 'Winter (October to March)',
        status: 'ideal',
        warningNote: null,
        tips: ['Pleasant weather ideal for outdoor fort exploration', 'Enjoy vibrant local winter festivals']
      }
    ]
  });

  console.log('✨ Circuit Seeding Complete!');
}

main()
  .catch((e) => {
    console.error('❌ Circuit Seeding failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
