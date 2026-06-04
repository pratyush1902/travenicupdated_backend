const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const bcrypt = require('bcrypt');

async function seed() {
  console.log('🌱 Seeding Travenic dummy data...\n');

  try {
    // ===================== CLEAN EXISTING DATA =====================
    console.log('🧹 Cleaning existing data...');
    
    // Ordered by dependency (leaf to root)
    await prisma.block.deleteMany();
    await prisma.slot.deleteMany();
    await prisma.itinerarySpot.deleteMany();
    await prisma.itinerarySlot.deleteMany();
    await prisma.itineraryDay.deleteMany();
    await prisma.itineraryItem.deleteMany();
    await prisma.tripDay.deleteMany();
    await prisma.bookingStatusLog.deleteMany();
    await prisma.billItem.deleteMany();
    await prisma.bill.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.tripDestination.deleteMany();
    await prisma.trip.deleteMany();
    await prisma.user.deleteMany();
    await prisma.travelRoute.deleteMany();
    await prisma.activity.deleteMany();
    await prisma.travelSpot.deleteMany();
    await prisma.zone.deleteMany();
    await prisma.destination.deleteMany();
    await prisma.state.deleteMany();

    // ===================== USER: ADMIN =====================
    const passwordHash = await bcrypt.hash('admin123', 10);
    const admin = await prisma.user.create({
      data: {
        fullName: 'Admin User',
        email: 'admin@travenic.com',
        passwordHash,
        role: 'ADMIN',
        plan: 'PRO',
        isVerified: true
      }
    });
    console.log('✅ User:', admin.email);

    // ===================== STATE: MEGHALAYA =====================
    const meghalaya = await prisma.state.create({
      data: {
        name: 'Meghalaya',
        code: 'ML',
        description: 'The Abode of Clouds.',
      },
    });
    console.log('✅ State:', meghalaya.name);

    // ===================== DESTINATIONS =====================
    const shillong = await prisma.destination.create({
      data: {
        name: 'Shillong',
        slug: 'shillong',
        description: 'The Scotland of the East.',
        stateId: meghalaya.id,
      },
    });
    console.log('✅ Destination:', shillong.name);

    // ===================== TRAVEL SPOTS =====================
    const umiamLake = await prisma.travelSpot.create({
      data: {
        name: 'Umiam Lake',
        slug: 'umiam-lake',
        description: 'A stunning man-made reservoir.',
        latitude: 25.6579,
        longitude: 91.8975,
        visitDurationMinutes: 120,
        destinationId: shillong.id,
        imageUrl: 'https://images.unsplash.com/photo-1596422846543-75c6fc18a594',
      },
    });

    const wardsLake = await prisma.travelSpot.create({
      data: {
        name: "Ward's Lake",
        slug: 'wards-lake',
        description: 'A beautiful artificial lake.',
        latitude: 25.5735,
        longitude: 91.8846,
        visitDurationMinutes: 60,
        destinationId: shillong.id,
        imageUrl: 'https://images.unsplash.com/photo-1596422846543-75c6fc18a594',
      },
    });

    const policeBazaar = await prisma.travelSpot.create({
      data: {
        name: 'Police Bazaar',
        slug: 'police-bazaar',
        description: 'The bustling commercial hub.',
        latitude: 25.5744,
        longitude: 91.8832,
        visitDurationMinutes: 90,
        destinationId: shillong.id,
        imageUrl: 'https://images.unsplash.com/photo-1596422846543-75c6fc18a594',
      },
    });

    console.log('✅ Travel Spots Created');

    // ===================== ACTIVITIES =====================
    await prisma.activity.create({
        data: { name: 'Kayaking', description: 'Kayak in the lake.', price: 500, travelSpotId: umiamLake.id }
    });
    await prisma.activity.create({
        data: { name: 'Boating', description: 'Speed boat ride.', price: 300, travelSpotId: umiamLake.id }
    });
    console.log('✅ Activities Created');

    // ===================== TRIP =====================
    const startDate = new Date();
    const endDate = new Date();
    endDate.setDate(startDate.getDate() + 3);

    const trip = await prisma.trip.create({
      data: {
        title: 'Shillong Exploration',
        startDate,
        endDate,
        userId: admin.id,
        destinationId: shillong.id,
        status: 'PLANNED',
      }
    });

    const day1 = await prisma.itineraryDay.create({
      data: {
        tripId: trip.id,
        dayNumber: 1,
        date: startDate,
        destinationId: shillong.id
      }
    });

    const morningSlot = await prisma.slot.create({
      data: {
        dayId: day1.id,
        slotType: 'MORNING',
        startTime: '09:00',
        endTime: '12:00',
        position: 0
      }
    });

    await prisma.block.create({
      data: {
        slotId: morningSlot.id,
        blockType: 'SPOT',
        spotId: umiamLake.id,
        title: umiamLake.name,
        startTime: '09:00',
        endTime: '11:00',
        duration: 120,
        orderIndex: 0
      }
    });

    console.log('✅ Trip and Initial Itinerary Created');
    console.log('\n🎉 Seed completed successfully!');
    console.log('Log in with: admin@travenic.com / admin123');

  } catch (error) {
    console.error('❌ Seed failed:', error);
  } finally {
    await prisma.$disconnect();
  }
}

seed();
