const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');
const prisma = new PrismaClient();

async function seed() {
  console.log('🌱 Seeding Travenic v2 Database (Extended Spots)...\n');

  // ===================== CLEAN EXISTING DATA =====================
  console.log('🧹 Cleaning existing data...');
  await prisma.block.deleteMany();
  await prisma.slot.deleteMany();
  await prisma.itinerarySpot.deleteMany();
  await prisma.itinerarySlot.deleteMany();
  await prisma.itineraryDay.deleteMany();
  await prisma.itineraryItem.deleteMany();
  await prisma.tripDay.deleteMany();
  await prisma.tripDestination.deleteMany();
  await prisma.billItem.deleteMany();
  await prisma.bill.deleteMany();
  await prisma.bookingStatusLog.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.activity.deleteMany();
  await prisma.travelRoute.deleteMany();
  await prisma.travelSpot.deleteMany();
  await prisma.zone.deleteMany();
  await prisma.trip.deleteMany();
  await prisma.destination.deleteMany();
  await prisma.state.deleteMany();
  await prisma.user.deleteMany();

  // ===================== USERS PHASE =====================
  console.log('👤 Creating Users...');
  const passwordHash = await bcrypt.hash('password123', 12);
  
  const traveler = await prisma.user.create({
    data: {
      fullName: 'Test Traveler',
      email: 'test@travenic.com',
      passwordHash,
      role: 'TRAVELER',
      plan: 'FREE',
      isVerified: true
    }
  });

  // ===================== LOCATION PHASE =====================
  console.log('📍 Creating Locations...');
  
  const meghalaya = await prisma.state.create({
    data: { 
      name: 'Meghalaya', 
      code: 'ML', 
      description: 'Abode of Clouds — a lush, misty paradise in Northeast India known for living root bridges, waterfalls, and rolling green hills.',
      coverImage: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=1200&q=85'
    }
  });

  const shillong = await prisma.destination.create({
    data: { 
      name: 'Shillong', 
      slug: 'shillong', 
      stateId: meghalaya.id,
      description: 'The Scotland of the East — a charming hill station with colonial architecture, pine forests, and breathtaking viewpoints.',
      heroImage: 'https://images.unsplash.com/photo-1544256221-ca467e23363f?w=1200&q=85',
      avgDays: 4,
      priorityScore: 9,
      type: 'city'
    }
  });

  const rajasthan = await prisma.state.create({
    data: { 
      name: 'Rajasthan', 
      code: 'RJ', 
      description: 'Land of Kings — a vibrant tapestry of royal forts, golden deserts, colorful bazaars, and timeless palaces.',
      coverImage: 'https://images.unsplash.com/photo-1599661046289-e31897846e41?w=1200&q=85'
    }
  });

  const jaipur = await prisma.destination.create({
    data: { 
      name: 'Jaipur', 
      slug: 'jaipur', 
      stateId: rajasthan.id,
      description: 'The Pink City — India\'s first planned city, famed for its stunning Amber Fort, Hawa Mahal, and vibrant markets brimming with textiles and gems.',
      heroImage: 'https://images.unsplash.com/photo-1590050752117-23a9d7fc2173?w=1200&q=85',
      avgDays: 3,
      priorityScore: 10,
      type: 'city'
    }
  });

  const cherrapunji = await prisma.destination.create({
    data: { 
      name: 'Cherrapunji', 
      slug: 'cherrapunji', 
      stateId: meghalaya.id,
      description: 'Sohra — a land of high cliffs, deep caves, mystical living root bridges, and cascades plunging into lush valleys.',
      heroImage: 'https://images.unsplash.com/photo-1544256221-ca467e23363f?w=1200&q=85',
      avgDays: 3,
      priorityScore: 9,
      type: 'city'
    }
  });

  // ===================== TRAVEL SPOTS: JAIPUR =====================
  console.log('🏯 Adding Jaipur Spots...');
  const hawaMahal = await prisma.travelSpot.create({
    data: { 
      name: 'Hawa Mahal', 
      slug: 'hawa-mahal', 
      latitude: 26.9239, 
      longitude: 75.8267, 
      destinationId: jaipur.id,
      description: 'The Palace of Winds, a high screen wall built so the women of the royal household could observe street festivals while unseen from the outside.',
      imageUrl: 'https://images.unsplash.com/photo-1599661046289-e31897846e41?w=800&q=80',
      visitDurationMinutes: 45,
      type: 'park',
      tags: ['historical', 'culture', 'heritage', 'architecture']
    }
  });

  const amerFort = await prisma.travelSpot.create({
    data: { 
      name: 'Amer Fort', 
      slug: 'amer-fort', 
      latitude: 26.9855, 
      longitude: 75.8513, 
      destinationId: jaipur.id,
      description: 'A majestic fort located high on a hill, known for its artistic Hindu style elements and large ramparts.',
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-23a9d7fc2173?w=800&q=80',
      visitDurationMinutes: 120,
      type: 'viewpoint',
      tags: ['adventure', 'trek', 'culture', 'heritage', 'scenic']
    }
  });

  const cityPalace = await prisma.travelSpot.create({
    data: { 
      name: 'City Palace', 
      slug: 'city-palace', 
      latitude: 26.9258, 
      longitude: 75.8237, 
      destinationId: jaipur.id,
      description: 'A complex of courtyards, gardens and buildings, the City Palace is a striking blend of Rajasthani and Mughal architecture.',
      imageUrl: 'https://images.unsplash.com/photo-1602187340333-e1afeb6c3383?w=800&q=80',
      visitDurationMinutes: 90,
      type: 'park',
      tags: ['culture', 'heritage', 'museum']
    }
  });

  const jantarMantar = await prisma.travelSpot.create({
    data: { 
      name: 'Jantar Mantar', 
      slug: 'jantar-mantar', 
      latitude: 26.9248, 
      longitude: 75.8246, 
      destinationId: jaipur.id,
      description: 'A collection of nineteen architectural astronomical instruments built by the Rajput king Sawai Jai Singh II.',
      imageUrl: 'https://images.unsplash.com/photo-1587573088697-b4fa104646fe?w=800&q=80',
      visitDurationMinutes: 60,
      type: 'museum',
      tags: ['museum', 'culture', 'historical']
    }
  });

  const patrikaGate = await prisma.travelSpot.create({
    data: { 
      name: 'Patrika Gate', 
      slug: 'patrika-gate', 
      latitude: 26.8531, 
      longitude: 75.8055, 
      destinationId: jaipur.id,
      description: 'The ninth gate of Jaipur, a stunning and colorful monument that serves as the entrance to Jawahar Circle Garden.',
      imageUrl: 'https://images.unsplash.com/photo-1640523171359-52e008d13e8f?w=800&q=80',
      visitDurationMinutes: 30,
      type: 'park',
      tags: ['leisure', 'culture', 'photography']
    }
  });

  const albertHall = await prisma.travelSpot.create({
    data: { 
      name: 'Albert Hall Museum', 
      slug: 'albert-hall', 
      latitude: 26.9116, 
      longitude: 75.8194, 
      destinationId: jaipur.id,
      description: 'The oldest museum of the state and functions as the state museum of Rajasthan, India.',
      imageUrl: 'https://images.unsplash.com/photo-1593504118029-79a0b1bc67ae?w=800&q=80',
      visitDurationMinutes: 90,
      type: 'museum',
      tags: ['museum', 'culture', 'heritage']
    }
  });

  const nahargarh = await prisma.travelSpot.create({
    data: { 
      name: 'Nahargarh Fort', 
      slug: 'nahargarh', 
      latitude: 26.9374, 
      longitude: 75.8155, 
      destinationId: jaipur.id,
      description: 'Nahargarh Fort stands on the edge of the Aravalli Hills, overlooking the city of Jaipur.',
      imageUrl: 'https://images.unsplash.com/photo-1650882143098-956f4d17ecce?w=800&q=80',
      visitDurationMinutes: 120,
      type: 'viewpoint',
      tags: ['viewpoint', 'adventure', 'nature', 'scenic']
    }
  });

  const jalMahal = await prisma.travelSpot.create({
    data: { 
      name: 'Jal Mahal', 
      slug: 'jal-mahal', 
      latitude: 26.9535, 
      longitude: 75.8462, 
      destinationId: jaipur.id,
      description: 'A palace in the middle of the Man Sagar Lake in Jaipur city, the capital of the state of Rajasthan, India.',
      imageUrl: 'https://images.unsplash.com/photo-1599661046289-e31897846e41?w=800&q=80',
      visitDurationMinutes: 30,
      type: 'lake',
      tags: ['lake', 'nature', 'leisure', 'scenic']
    }
  });

  // ===================== TRAVEL SPOTS: SHILLONG =====================
  console.log('🌲 Adding Shillong Spots...');
  const umiamLake = await prisma.travelSpot.create({
    data: { 
      name: 'Umiam Lake', 
      slug: 'umiam-lake', 
      latitude: 25.6579, 
      longitude: 91.8975, 
      destinationId: shillong.id,
      description: 'A beautiful reservoir in the hills, popular for boating, water sports, and lakeside picnics.',
      imageUrl: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=800&q=80',
      visitDurationMinutes: 90,
      type: 'lake',
      tags: ['lake', 'nature', 'leisure', 'boating', 'relaxation']
    }
  });

  const elephantFalls = await prisma.travelSpot.create({
    data: { 
      name: 'Elephant Falls', 
      slug: 'elephant-falls', 
      latitude: 25.5342, 
      longitude: 91.8211, 
      destinationId: shillong.id,
      description: 'A three-step crystal clear waterfall, named after an elephant-shaped rock at its foot.',
      imageUrl: 'https://images.unsplash.com/photo-1622312217621-3e0e7136cd7b?w=800&q=80',
      visitDurationMinutes: 60,
      type: 'waterfall',
      tags: ['waterfall', 'nature', 'scenic']
    }
  });

  const shillongPeak = await prisma.travelSpot.create({
    data: { 
      name: 'Shillong Peak', 
      slug: 'shillong-peak', 
      latitude: 25.5306, 
      longitude: 91.8486, 
      destinationId: shillong.id,
      description: 'The highest point in Meghalaya, offering a breathtaking panoramic view of the entire city.',
      imageUrl: 'https://images.unsplash.com/photo-1544256221-ca467e23363f?w=800&q=80',
      visitDurationMinutes: 45,
      type: 'viewpoint',
      tags: ['viewpoint', 'nature', 'scenic']
    }
  });

  const wardsLake = await prisma.travelSpot.create({
    data: { 
      name: 'Ward\'s Lake', 
      slug: 'wards-lake', 
      latitude: 25.5772, 
      longitude: 91.8845, 
      destinationId: shillong.id,
      description: 'A horseshoe-shaped artificial lake with an ornate wooden bridge, surrounded by lush gardens.',
      imageUrl: 'https://images.unsplash.com/photo-1616453913072-46603aebf3ba?w=800&q=80',
      visitDurationMinutes: 60,
      type: 'lake',
      tags: ['lake', 'park', 'leisure', 'relaxation']
    }
  });

  const donBoscoMuseum = await prisma.travelSpot.create({
    data: { 
      name: 'Don Bosco Museum', 
      slug: 'don-bosco-museum', 
      latitude: 25.5862, 
      longitude: 91.8797, 
      destinationId: shillong.id,
      description: 'A major landmark in Shillong, showcasing the rich cultural heritage of Northeast India.',
      imageUrl: 'https://images.unsplash.com/photo-1587974928442-77dc3e5dba70?w=800&q=80',
      visitDurationMinutes: 120,
      type: 'museum',
      tags: ['museum', 'culture', 'heritage']
    }
  });

  const laitlumCanyons = await prisma.travelSpot.create({
    data: { 
      name: 'Laitlum Canyons', 
      slug: 'laitlum-canyons', 
      latitude: 25.4497, 
      longitude: 91.9056, 
      destinationId: shillong.id,
      description: 'The "End of Hills," offering stunning views of deep gorges and lush green valleys.',
      imageUrl: 'https://images.unsplash.com/photo-1581412039211-13768f54c93f?w=800&q=80',
      visitDurationMinutes: 90,
      type: 'viewpoint',
      tags: ['canyon', 'viewpoint', 'adventure', 'nature', 'trek', 'scenic']
    }
  });

  const policeBazar = await prisma.travelSpot.create({
    data: { 
      name: 'Police Bazar', 
      slug: 'police-bazar', 
      latitude: 25.5700, 
      longitude: 91.8800, 
      destinationId: shillong.id,
      description: 'The vibrant main shopping hub and commercial center of Shillong city.',
      imageUrl: 'https://images.unsplash.com/photo-1587974928442-77dc3e5dba70?w=800&q=80',
      visitDurationMinutes: 90,
      type: 'market',
      tags: ['market', 'culture', 'shopping', 'leisure']
    }
  });

  const sacredForest = await prisma.travelSpot.create({
    data: { 
      name: 'Mawphlang Sacred Forest', 
      slug: 'mawphlang-sacred-forest', 
      latitude: 25.4500, 
      longitude: 91.7500, 
      destinationId: shillong.id,
      description: 'An ancient, holy grove preserved for centuries by local Khasi tribal customs.',
      imageUrl: 'https://images.unsplash.com/photo-1581412039211-13768f54c93f?w=800&q=80',
      visitDurationMinutes: 120,
      type: 'park',
      tags: ['park', 'nature', 'trek', 'culture', 'heritage']
    }
  });

  // ===================== TRAVEL SPOTS: CHERRAPUNJI =====================
  console.log('🌧️ Adding Cherrapunji Spots...');
  const rootBridge = await prisma.travelSpot.create({
    data: { 
      name: 'Double Decker Living Root Bridge', 
      slug: 'root-bridge', 
      latitude: 25.2500, 
      longitude: 91.6700, 
      destinationId: cherrapunji.id,
      description: 'A spectacular double-decker bridge handcrafted from the living roots of rubber trees.',
      imageUrl: 'https://images.unsplash.com/photo-1501785888041-af3ef285b470?w=800&q=80',
      visitDurationMinutes: 240,
      type: 'trek',
      tags: ['trek', 'adventure', 'nature']
    }
  });

  const nohkalikaiFalls = await prisma.travelSpot.create({
    data: { 
      name: 'Nohkalikai Falls', 
      slug: 'nohkalikai-falls', 
      latitude: 25.2700, 
      longitude: 91.6800, 
      destinationId: cherrapunji.id,
      description: 'The tallest plunge waterfall in India, cascading down a dramatic cliff surrounded by dense green forest.',
      imageUrl: 'https://images.unsplash.com/photo-1622312217621-3e0e7136cd7b?w=800&q=80',
      visitDurationMinutes: 60,
      type: 'waterfall',
      tags: ['waterfall', 'nature', 'scenic']
    }
  });

  const mawsmaiCave = await prisma.travelSpot.create({
    data: { 
      name: 'Mawsmai Cave', 
      slug: 'mawsmai-cave', 
      latitude: 25.2200, 
      longitude: 91.7200, 
      destinationId: cherrapunji.id,
      description: 'A beautifully lit limestone cave featuring fascinating stalactite and stalagmite formations.',
      imageUrl: 'https://images.unsplash.com/photo-1587573088697-b4fa104646fe?w=800&q=80',
      visitDurationMinutes: 90,
      type: 'cave',
      tags: ['cave', 'adventure', 'nature']
    }
  });

  const arwahCave = await prisma.travelSpot.create({
    data: { 
      name: 'Arwah Cave', 
      slug: 'arwah-cave', 
      latitude: 25.2800, 
      longitude: 91.7100, 
      destinationId: cherrapunji.id,
      description: 'An expansive limestone cave famous for its visible pre-historic fossils, narrow passages, and water streams.',
      imageUrl: 'https://images.unsplash.com/photo-1587573088697-b4fa104646fe?w=800&q=80',
      visitDurationMinutes: 90,
      type: 'cave',
      tags: ['cave', 'adventure', 'fossils']
    }
  });

  const ecoPark = await prisma.travelSpot.create({
    data: { 
      name: 'Eco Park', 
      slug: 'eco-park', 
      latitude: 25.2600, 
      longitude: 91.7300, 
      destinationId: cherrapunji.id,
      description: 'A peaceful park on a plateau overlooking deep gorges and the vast plains of Bangladesh.',
      imageUrl: 'https://images.unsplash.com/photo-1616453913072-46603aebf3ba?w=800&q=80',
      visitDurationMinutes: 60,
      type: 'park',
      tags: ['park', 'leisure', 'nature', 'scenic']
    }
  });

  const sevenSisters = await prisma.travelSpot.create({
    data: { 
      name: 'Seven Sisters Falls', 
      slug: 'seven-sisters-falls', 
      latitude: 25.2400, 
      longitude: 91.7500, 
      destinationId: cherrapunji.id,
      description: 'A spectacular seven-segmented waterfall that plunges over steep limestone cliffs during the monsoons.',
      imageUrl: 'https://images.unsplash.com/photo-1622312217621-3e0e7136cd7b?w=800&q=80',
      visitDurationMinutes: 60,
      type: 'waterfall',
      tags: ['waterfall', 'nature', 'scenic']
    }
  });

  const weiSawdong = await prisma.travelSpot.create({
    data: { 
      name: 'Wei Sawdong Falls', 
      slug: 'wei-sawdong', 
      latitude: 25.3100, 
      longitude: 91.7100, 
      destinationId: cherrapunji.id,
      description: 'A gorgeous three-tiered waterfall known for its striking emerald-blue pool.',
      imageUrl: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=800&q=80',
      visitDurationMinutes: 90,
      type: 'waterfall',
      tags: ['waterfall', 'nature', 'scenic', 'trek', 'adventure']
    }
  });

  const gardenOfCaves = await prisma.travelSpot.create({
    data: { 
      name: 'Garden of Caves', 
      slug: 'garden-of-caves', 
      latitude: 25.3200, 
      longitude: 91.7300, 
      destinationId: cherrapunji.id,
      description: 'A natural park featuring caves, cascades, seasonal waterfalls, and lush vegetation.',
      imageUrl: 'https://images.unsplash.com/photo-1616453913072-46603aebf3ba?w=800&q=80',
      visitDurationMinutes: 60,
      type: 'park',
      tags: ['park', 'nature', 'leisure']
    }
  });

  const freeExploration = await prisma.travelSpot.create({
    data: { 
      name: 'Free Exploration', 
      slug: 'free-exploration', 
      latitude: 0, 
      longitude: 0, 
      destinationId: jaipur.id, // Linked to one but used globally as placeholder
      description: 'Dedicated time for spontaneous discoveries and local hidden gems.',
      imageUrl: 'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?w=800&q=80',
      visitDurationMinutes: 120
    }
  });

  // ===================== TRIPS PHASE =====================
  console.log('✈️ Creating Trips...');
  
  const tripShillong = await prisma.trip.create({
    data: {
      title: 'Shillong Winter Escape',
      startDate: new Date('2026-12-01'),
      endDate: new Date('2026-12-05'),
      userId: traveler.id,
      destinationId: shillong.id,
      status: 'PLANNED'
    }
  });

  const tripJaipur = await prisma.trip.create({
    data: {
      title: 'Royal Jaipur Tour',
      startDate: new Date('2026-11-10'),
      endDate: new Date('2026-11-12'),
      userId: traveler.id,
      destinationId: jaipur.id,
      status: 'CONFIRMED'
    }
  });

  // ===================== COMPATIBILITY LAYER: tripDays =====================
  console.log('🔄 Creating Legacy Compatibility (tripDays)...');
  
  for (let i = 1; i <= 5; i++) {
    const date = new Date('2026-12-01');
    date.setDate(date.getDate() + i - 1);
    const tripDay = await prisma.tripDay.create({
      data: { tripId: tripShillong.id, dayNumber: i, date }
    });
    if (i === 1) {
      await prisma.itineraryItem.create({
        data: { tripDayId: tripDay.id, orderIndex: 0, startTime: '09:00', travelSpotId: umiamLake.id, notes: 'Legacy Preview' }
      });
    }
  }

  for (let i = 1; i <= 3; i++) {
    const date = new Date('2026-11-10');
    date.setDate(date.getDate() + i - 1);
    const tripDay = await prisma.tripDay.create({
      data: { tripId: tripJaipur.id, dayNumber: i, date }
    });
    if (i === 1) {
      await prisma.itineraryItem.create({
        data: { tripDayId: tripDay.id, orderIndex: 0, startTime: '10:00', travelSpotId: hawaMahal.id, notes: 'Legacy Preview' }
      });
    }
  }

  // ===================== MODERN ITINERARY DATA =====================
  console.log('🗓️ Generating Modern Data...');
  
  // Jaipur - Day 1 Timeline (Multiple spots for drag and drop testing)
  const jaipurItinDay1 = await prisma.itineraryDay.create({
    data: { tripId: tripJaipur.id, dayNumber: 1, date: new Date('2026-11-10'), destinationId: jaipur.id }
  });

  const morningJaipur = await prisma.slot.create({
    data: { dayId: jaipurItinDay1.id, slotType: 'MORNING', startTime: '09:00', endTime: '12:00', position: 1 }
  });

  await prisma.block.create({
    data: { slotId: morningJaipur.id, blockType: 'SPOT', spotId: hawaMahal.id, title: 'Hawa Mahal', orderIndex: 1, duration: 45, startTime: '09:00', endTime: '09:45' }
  });
  await prisma.block.create({
    data: { slotId: morningJaipur.id, blockType: 'SPOT', spotId: cityPalace.id, title: 'City Palace', orderIndex: 2, duration: 90, startTime: '10:00', endTime: '11:30' }
  });

  const afternoonJaipur = await prisma.slot.create({
    data: { dayId: jaipurItinDay1.id, slotType: 'AFTERNOON', startTime: '12:30', endTime: '16:00', position: 2 }
  });

  await prisma.block.create({
    data: { slotId: afternoonJaipur.id, blockType: 'SPOT', spotId: jantarMantar.id, title: 'Jantar Mantar', orderIndex: 1, duration: 60, startTime: '13:00', endTime: '14:00' }
  });
  await prisma.block.create({
    data: { slotId: afternoonJaipur.id, blockType: 'SPOT', spotId: albertHall.id, title: 'Albert Hall Museum', orderIndex: 2, duration: 90, startTime: '14:30', endTime: '16:00' }
  });

  // Shillong - Day 1 Timeline
  const shillongItinDay1 = await prisma.itineraryDay.create({
    data: { tripId: tripShillong.id, dayNumber: 1, date: new Date('2026-12-01'), destinationId: shillong.id }
  });

  const morningShillong = await prisma.slot.create({
    data: { dayId: shillongItinDay1.id, slotType: 'MORNING', startTime: '09:00', endTime: '12:00', position: 1 }
  });

  await prisma.block.create({
    data: { slotId: morningShillong.id, blockType: 'SPOT', spotId: umiamLake.id, title: 'Umiam Lake', orderIndex: 1, duration: 90, startTime: '09:00', endTime: '10:30' }
  });
  await prisma.block.create({
    data: { slotId: morningShillong.id, blockType: 'SPOT', spotId: elephantFalls.id, title: 'Elephant Falls', orderIndex: 2, duration: 60, startTime: '11:00', endTime: '12:00' }
  });

  console.log('\n🎉 Seed completed successfully with extended spots!');
}

seed()
  .catch((e) => {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
