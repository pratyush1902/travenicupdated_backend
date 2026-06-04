const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const bcrypt = require('bcrypt');

async function seed() {
  console.log('🚀 Starting Comprehensive Data Seeding for Travenic...');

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
    await prisma.tripMember.deleteMany();
    await prisma.tripDestination.deleteMany();
    await prisma.tripStartDetails.deleteMany();
    await prisma.tripEndDetails.deleteMany();
    await prisma.expense.deleteMany();
    await prisma.tripNote.deleteMany();
    await prisma.tripChecklist.deleteMany();
    await prisma.tripShareToken.deleteMany();
    await prisma.spotVisit.deleteMany();
    await prisma.aIGenerationLog.deleteMany(); // Fixed case: aIGenerationLog
    await prisma.trip.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.user.deleteMany();
    await prisma.travelRoute.deleteMany();
    await prisma.activity.deleteMany();
    await prisma.travelSpot.deleteMany();
    await prisma.zone.deleteMany();
    await prisma.destination.deleteMany();
    await prisma.state.deleteMany();

    console.log('✅ Database cleaned.');

    // ===================== USERS =====================
    console.log('👤 Creating users...');
    const hashedPwd = await bcrypt.hash('password123', 10);
    const adminPwd = await bcrypt.hash('Admin@123', 10);

    const admin = await prisma.user.create({
      data: {
        fullName: 'Travenic Admin',
        email: 'admin@travenic.com',
        passwordHash: adminPwd,
        role: 'ADMIN',
        plan: 'PRO',
        isVerified: true
      }
    });

    const proUser = await prisma.user.create({
      data: {
        fullName: 'John Pro',
        email: 'pro@travenic.com',
        passwordHash: hashedPwd,
        role: 'TRAVELER',
        plan: 'PRO',
        aiGenerationsCount: 15,
        isVerified: true
      }
    });

    const freeUser = await prisma.user.create({
      data: {
        fullName: 'Jane Free',
        email: 'free@travenic.com',
        passwordHash: hashedPwd,
        role: 'TRAVELER',
        plan: 'FREE',
        aiGenerationsCount: 5, // Maxed out
        isVerified: true
      }
    });

    const collabUser1 = await prisma.user.create({
      data: {
        fullName: 'Alice Collab',
        email: 'collab1@travenic.com',
        passwordHash: hashedPwd,
        isVerified: true
      }
    });

    const collabUser2 = await prisma.user.create({
      data: {
        fullName: 'Bob Collab',
        email: 'collab2@travenic.com',
        passwordHash: hashedPwd,
        isVerified: true
      }
    });

    console.log('✅ Users created.');

    // ===================== LOCATION DATA (States & Destinations) =====================
    console.log('🗺️ Creating location data...');

    // MEGHALAYA
    const meghalaya = await prisma.state.create({
      data: {
        name: 'Meghalaya',
        code: 'ML',
        description: 'The Abode of Clouds.',
        coverImage: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=1200&q=85'
      }
    });

    const shillong = await prisma.destination.create({
      data: {
        name: 'Shillong',
        slug: 'shillong',
        stateId: meghalaya.id,
        description: 'The Scotland of the East.',
        heroImage: 'https://images.unsplash.com/photo-1544256221-ca467e23363f?w=1200&q=85'
      }
    });

    const cherrapunji = await prisma.destination.create({
      data: {
        name: 'Cherrapunji',
        slug: 'cherrapunji',
        stateId: meghalaya.id,
        description: 'Wettest place on earth.',
        heroImage: 'https://images.unsplash.com/photo-1544256221-ca467e23363f'
      }
    });

    // HIMACHAL
    const himachal = await prisma.state.create({
      data: {
        name: 'Himachal Pradesh',
        code: 'HP',
        description: 'The Land of Gods',
        coverImage: 'https://images.unsplash.com/photo-1626621341517-bbf3d9990a23'
      }
    });

    const manali = await prisma.destination.create({
      data: {
        name: 'Manali',
        slug: 'manali',
        stateId: himachal.id,
        description: 'Hub for adventure.',
        heroImage: 'https://images.unsplash.com/photo-1596484552834-6a58f850e0a1'
      }
    });

    console.log('✅ States and Destinations created.');

    // ===================== TRAVEL SPOTS & ACTIVITIES =====================
    console.log('📍 Creating travel spots and activities...');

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
        tags: ['lake', 'nature', 'boating'],
        priorityScore: 9,
        recommendedVisitSlot: 'morning'
      }
    });

    const kayaking = await prisma.activity.create({
      data: {
        name: 'Kayaking at Umiam',
        description: 'Enjoy a peaceful kayak ride.',
        price: 800,
        travelSpotId: umiamLake.id,
        isBookable: true,
        durationMinutes: 60
      }
    });

    const elephantFalls = await prisma.travelSpot.create({
      data: {
        name: 'Elephant Falls',
        slug: 'elephant-falls',
        description: 'Three-step waterfall.',
        latitude: 25.54,
        longitude: 91.82,
        visitDurationMinutes: 60,
        destinationId: shillong.id,
        imageUrl: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9',
        tags: ['waterfall', 'nature'],
        priorityScore: 8,
        recommendedVisitSlot: 'morning'
      }
    });

    console.log('✅ Spots and Activities created.');

    // ===================== TRIPS & ITINERARIES =====================
    console.log('✈️ Creating trips and itineraries...');

    // 1. PRO ONGOING TRIP (Collaborative)
    const proTripStart = new Date();
    proTripStart.setDate(proTripStart.getDate() - 1);
    const proTripEnd = new Date();
    proTripEnd.setDate(proTripEnd.getDate() + 5);

    const proTrip = await prisma.trip.create({
      data: {
        title: 'Meghalaya Monsoon Magic',
        startDate: proTripStart,
        endDate: proTripEnd,
        userId: proUser.id,
        destinationId: shillong.id,
        status: 'ONGOING',
        travelerCount: 3,
        travelStyle: 'Luxury',
        travelType: 'Nature',
        totalBudget: 50000,
        destinations: {
          create: [
            { destinationId: shillong.id, orderIndex: 0 },
            { destinationId: cherrapunji.id, orderIndex: 1 }
          ]
        },
        members: {
          create: [
            { userId: collabUser1.id, role: 'EDITOR' },
            { userId: collabUser2.id, role: 'VIEWER' }
          ]
        },
        startDetails: {
          create: {
            fromLocation: 'Guwahati Airport',
            toLocation: 'Shillong Hotel',
            mode: 'car',
            arrivalTime: new Date(proTripStart),
            notes: 'Private taxi booked.'
          }
        }
      }
    });

    // Day 1 Itinerary
    const day1 = await prisma.itineraryDay.create({
      data: {
        tripId: proTrip.id,
        dayNumber: 1,
        date: proTripStart,
        destinationId: shillong.id
      }
    });

    const d1_morning = await prisma.slot.create({
      data: { dayId: day1.id, slotType: 'MORNING', startTime: '09:00', endTime: '13:00' }
    });

    await prisma.block.createMany({
      data: [
        {
          slotId: d1_morning.id,
          blockType: 'SPOT',
          spotId: umiamLake.id,
          title: 'Umiam Lake Visit',
          duration: 120,
          orderIndex: 0,
          startTime: '09:30',
          endTime: '11:30'
        },
        {
          slotId: d1_morning.id,
          blockType: 'TRAVEL',
          title: 'Drive to Elephant Falls',
          duration: 45,
          orderIndex: 1,
          startTime: '11:30',
          endTime: '12:15',
          travelType: 'intra_destination'
        },
        {
          slotId: d1_morning.id,
          blockType: 'SPOT',
          spotId: elephantFalls.id,
          title: 'Elephant Falls',
          duration: 60,
          orderIndex: 2,
          startTime: '12:15',
          endTime: '13:15'
        }
      ]
    });

    // 2. FREE COMPLETED TRIP
    const freeTripStart = new Date();
    freeTripStart.setDate(freeTripStart.getDate() - 10);
    const freeTripEnd = new Date();
    freeTripEnd.setDate(freeTripEnd.getDate() - 8);

    const freeTrip = await prisma.trip.create({
      data: {
        title: 'Manali Weekend',
        startDate: freeTripStart,
        endDate: freeTripEnd,
        userId: freeUser.id,
        destinationId: manali.id,
        status: 'COMPLETED'
      }
    });

    console.log('✅ Trips created.');

    // ===================== PAYMENTS & BOOKINGS =====================
    console.log('💳 Creating payments and bookings...');

    await prisma.payment.create({
      data: {
        userId: proUser.id,
        amount: 499,
        status: 'SUCCESS',
        type: 'PLAN_UPGRADE',
        razorpayOrderId: 'order_PRO_123',
        razorpayPaymentId: 'pay_PRO_123'
      }
    });

    const booking = await prisma.booking.create({
      data: {
        userId: proUser.id,
        tripId: proTrip.id,
        activityId: kayaking.id,
        numberOfPersons: 2,
        totalAmount: 1600,
        status: 'PAID',
        razorpayOrderId: 'order_BK_123',
        razorpayPaymentId: 'pay_BK_123',
        bill: {
          create: {
            billNumber: 'BILL-1001',
            subtotal: 1600,
            platformFee: 50,
            grandTotal: 1650,
            isPaid: true,
            billItems: {
              create: [
                { description: 'Kayaking Session', quantity: 2, unitPrice: 800, totalPrice: 1600 }
              ]
            }
          }
        }
      }
    });

    await prisma.bookingStatusLog.create({
      data: {
        bookingId: booking.id,
        fromStatus: 'PENDING',
        toStatus: 'PAID',
        note: 'Automatic confirmation.'
      }
    });

    console.log('✅ Payments and Bookings created.');

    // ===================== EXTRAS =====================
    console.log('📝 Creating extras...');

    await prisma.expense.createMany({
      data: [
        { tripId: proTrip.id, userId: proUser.id, title: 'Dinner', amount: 1500, category: 'Food' },
        { tripId: proTrip.id, userId: collabUser1.id, title: 'Taxi', amount: 500, category: 'Transport' }
      ]
    });

    await prisma.tripNote.create({
      data: {
        tripId: proTrip.id,
        userId: proUser.id,
        content: 'Loved the waterfalls!',
        mood: '😊'
      }
    });

    await prisma.tripChecklist.create({
      data: {
        tripId: proTrip.id,
        item: 'Carry umbrellas',
        isChecked: true,
        category: 'Packing'
      }
    });

    await prisma.aIGenerationLog.create({
      data: {
        userId: proUser.id,
        model: 'gemini-1.5-flash',
        promptTokens: 1000,
        outputTokens: 500,
        latencyMs: 2000,
        success: true
      }
    });

    console.log('✅ Extras created.');

    console.log('\n✨ SEEDING COMPLETE! ✨');
    console.log('-------------------------');
    console.log('Admin: admin@travenic.com / Admin@123');
    console.log('Pro User: pro@travenic.com / password123');
    console.log('Free User: free@travenic.com / password123');
    console.log('-------------------------');

  } catch (error) {
    console.error('❌ Seed failed:', error);
  } finally {
    await prisma.$disconnect();
  }
}

seed();
