const prisma = require('../src/config/database');
const { v4: uuidv4 } = require('uuid');

async function seedTestData() {
  console.log('🌱 Starting full-scale dummy data seeding...');

  // Configuration
  const NUM_STATES = 5;
  const DESTINATIONS_PER_STATE = 10;
  const SPOTS_PER_DESTINATION = 10;
  const TOTAL_ACTIVITIES = 100;

  const statesData = [
    { name: 'Himachal Pradesh', code: 'HP', desc: 'The Land of Gods — known for its high-altitude Himalayan landscapes, trekking, and skiing.' },
    { name: 'Goa', code: 'GA', desc: 'The Pearl of the Orient — famous for its beaches, nightlife, and world heritage architecture.' },
    { name: 'Sikkim', code: 'SK', desc: 'Valley of Rice — a mystical land of mountains, monasteries, and orchids.' },
    { name: 'Uttarakhand', code: 'UK', desc: 'Devbhoomi — spiritual centers, yoga retreats, and the gateway to the Himalayas.' },
    { name: 'Tamil Nadu', code: 'TN', desc: 'The Land of Temples — rich cultural heritage, Dravidian architecture, and beautiful coastlines.' }
  ];

  const destinationSuffixes = ['Hills', 'Valley', 'City', 'Beach', 'Highlands', 'Retreat', 'Sanctuary', 'Gardens', 'Harbor', 'Point'];
  const spotTypes = ['park', 'temple', 'trek', 'museum', 'village', 'lake', 'market', 'cave', 'viewpoint', 'waterfall'];
  const activityTitles = ['Trekking Adventure', 'Local Food Tour', 'Heritage Walk', 'Photography Session', 'Cultural Workshop', 'Zip Lining', 'Rock Climbing', 'Sunset Cruise', 'Yoga Session', 'Nature Trail'];

  try {
    const allSpots = [];

    // 1. Create States
    for (const sData of statesData) {
      const state = await prisma.state.upsert({
        where: { name: sData.name },
        update: {},
        create: {
          name: sData.name,
          code: sData.code,
          description: sData.desc,
        }
      });
      console.log(`✅ State Created: ${state.name}`);

      // 2. Create Destinations for each State
      for (let i = 1; i <= DESTINATIONS_PER_STATE; i++) {
        const dName = `${sData.name} ${destinationSuffixes[i-1]}`;
        const destination = await prisma.destination.upsert({
          where: { name_stateId: { name: dName, stateId: state.id } },
          update: {},
          create: {
            name: dName,
            slug: `${dName.toLowerCase().replace(/\s+/g, '-')}-${uuidv4().substring(0, 8)}`,
            description: `A beautiful ${destinationSuffixes[i-1].toLowerCase()} in ${sData.name}.`,
            stateId: state.id
          }
        });

        // 3. Create Travel Spots for each Destination
        const spotsToCreate = [];
        for (let j = 1; j <= SPOTS_PER_DESTINATION; j++) {
          const sType = spotTypes[Math.floor(Math.random() * spotTypes.length)];
          const sName = `${destination.name} ${sType.charAt(0).toUpperCase() + sType.slice(1)} ${j}`;
          
          spotsToCreate.push({
            name: sName,
            slug: `${sName.toLowerCase().replace(/\s+/g, '-')}-${uuidv4().substring(0, 8)}`,
            description: `Explore the amazing ${sName} in ${destination.name}.`,
            type: sType,
            latitude: 20 + Math.random() * 10,  // Random lat between 20-30
            longitude: 75 + Math.random() * 15, // Random lon between 75-90
            visitDurationMinutes: 60 + Math.floor(Math.random() * 180),
            priorityScore: Math.floor(Math.random() * 10) + 1,
            destinationId: destination.id,
          });
        }
        
        // We use create because we generated unique slugs
        // Batching for performance
        await prisma.travelSpot.createMany({
          data: spotsToCreate,
          skipDuplicates: true
        });

        const createdSpots = await prisma.travelSpot.findMany({
          where: { destinationId: destination.id },
          select: { id: true }
        });
        allSpots.push(...createdSpots.map(s => s.id));
      }
      console.log(`   - Created ${DESTINATIONS_PER_STATE} destinations for ${state.name}`);
    }

    // 4. Create Activities distributed across spots
    console.log(`📦 Generating ${TOTAL_ACTIVITIES} activities...`);
    const activitiesToCreate = [];
    for (let k = 0; k < TOTAL_ACTIVITIES; k++) {
      const randomSpotId = allSpots[Math.floor(Math.random() * allSpots.length)];
      const aTitleIdx = Math.floor(Math.random() * activityTitles.length);
      
      activitiesToCreate.push({
        name: activityTitles[aTitleIdx], // Changed from title
        description: `Experience the best of ${activityTitles[aTitleIdx].toLowerCase()} at our curated location.`,
        price: 200 + Math.floor(Math.random() * 2000), // Changed from pricePerPerson
        durationMinutes: 30 + Math.floor(Math.random() * 240),
        difficulty: ['Easy', 'Moderate', 'Hard'][Math.floor(Math.random() * 3)],
        travelSpotId: randomSpotId
      });
    }

    await prisma.activity.createMany({
      data: activitiesToCreate
    });

    console.log(`\n🎉 Seed completed! 5 States, 50 Destinations, 500 Spots, and 100 Activities created.`);

  } catch (error) {
    console.error('❌ Error during seeding:', error);
  } finally {
    await prisma.$disconnect();
  }
}

seedTestData();
