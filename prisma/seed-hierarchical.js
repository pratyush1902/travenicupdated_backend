const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding hierarchical itinerary...');

  // 1. Create User
  const user = await prisma.user.upsert({
    where: { email: 'arch@travenic.com' },
    update: {},
    create: {
      fullName: 'Architect User',
      email: 'arch@travenic.com',
      passwordHash: 'hashed_password', // Mock hash
    },
  });

  // 2. Create State
  const state = await prisma.state.upsert({
    where: { name: 'Rajasthan' },
    update: {},
    create: {
      name: 'Rajasthan',
      code: 'RJ',
      description: 'The Royal State of India',
    },
  });

  // 3. Create Destination
  const destination = await prisma.destination.create({
    data: {
      name: 'Jaipur',
      slug: 'jaipur-' + Date.now(),
      stateId: state.id,
      description: 'The Pink City',
    },
  });

  // 4. Create Travel Spots
  const spot1 = await prisma.travelSpot.create({
    data: {
      name: 'Hawa Mahal',
      slug: 'hawa-mahal-' + Date.now(),
      latitude: 26.9239,
      longitude: 75.8267,
      destinationId: destination.id,
    },
  });

  const spot2 = await prisma.travelSpot.create({
    data: {
      name: 'Amer Fort',
      slug: 'amer-fort-' + Date.now(),
      latitude: 26.9855,
      longitude: 75.8513,
      destinationId: destination.id,
    },
  });

  // 5. Create Trip
  const trip = await prisma.trip.create({
    data: {
      title: 'Royal Rajasthan Tour',
      startDate: new Date(),
      endDate: new Date(Date.now() + 86400000 * 3), // 3 days
      userId: user.id,
      destinationId: destination.id,
    },
  });

  // 6. Create Itinerary Day
  const itineraryDay = await prisma.itineraryDay.create({
    data: {
      tripId: trip.id,
      dayNumber: 1,
      date: new Date(),
      destinationId: destination.id,
    },
  });

  // 7. Create Itinerary Slots
  const morningSlot = await prisma.itinerarySlot.create({
    data: {
      dayId: itineraryDay.id,
      slotType: 'MORNING',
      startTime: '09:00',
      endTime: '12:00',
    },
  });

  const afternoonSlot = await prisma.itinerarySlot.create({
    data: {
      dayId: itineraryDay.id,
      slotType: 'AFTERNOON',
      startTime: '13:00',
      endTime: '17:00',
    },
  });

  // 8. Create Itinerary Spots
  await prisma.itinerarySpot.create({
    data: {
      slotId: morningSlot.id,
      spotId: spot1.id,
      visitOrder: 1,
    },
  });

  await prisma.itinerarySpot.create({
    data: {
      slotId: afternoonSlot.id,
      spotId: spot2.id,
      visitOrder: 1,
      travelMinutesFromPrevious: 30,
    },
  });

  console.log('✅ Hierarchical itinerary seeded successfully!');
  console.log('Trip ID:', trip.id);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
