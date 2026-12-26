/**
 * Idempotent Demo Data Seeder & Cleaner (Part 2 + Part C Walkable Coords)
 *
 * Usage:
 *   node prisma/seed-demo.js                                  # Seeds default DEMO - Sunridge Valley
 *   node prisma/seed-demo.js --lat=28.6139 --lng=77.2090      # Seeds walkable stops centered around office coords
 *   node prisma/seed-demo.js --clean                          # Deletes ALL demo records & demo@travenic.com cleanly
 *
 * Safety:
 *   Refuses to seed when NODE_ENV === 'production'.
 */
const path = require('path');
const cliArgsEarly = process.argv.slice(2);
const cliEnvEq = cliArgsEarly.find((a) => a.startsWith('--env-file='));
const cliEnvIdx = cliArgsEarly.indexOf('--env-file');
const explicitEnvFile = cliEnvEq
  ? cliEnvEq.slice('--env-file='.length).trim()
  : (cliEnvIdx !== -1 && cliEnvIdx + 1 < cliArgsEarly.length ? String(cliArgsEarly[cliEnvIdx + 1]).trim() : null);

require('dotenv').config({
  path: path.resolve(process.cwd(), explicitEnvFile || process.env.ENV_FILE || '.env'),
});
const bcrypt = require('bcrypt');
const prisma = require('../src/config/database');

const WEAK_DEMO_PASSWORDS = new Set(['demopass123', 'password123', 'admin123', '123456', '12345678', 'travenic123']);

function resolveDemoPassword(options = {}) {
  const pwd = options.demoPassword !== undefined ? options.demoPassword : process.env.DEMO_USER_PASSWORD;
  const raw = typeof pwd === 'string' ? pwd.trim() : '';
  if (!raw || raw.length < 12) {
    throw new Error('DEMO_USER_PASSWORD environment variable (>= 12 chars) is required to seed the demo user.');
  }
  if (WEAK_DEMO_PASSWORDS.has(raw.toLowerCase())) {
    throw new Error('DEMO_USER_PASSWORD is too weak. Choose a strong password (>= 12 characters).');
  }
  return raw;
}

function parseStartTimeMinutes(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const m = String(raw).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) {
    throw new Error('Invalid --start-time format. Expected HH:MM (24-hour clock, e.g. 14:30).');
  }
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) {
    throw new Error('Invalid --start-time value. Hours must be 00-23 and minutes 00-59.');
  }
  return h * 60 + min;
}

function formatHm(totalMinutes) {
  const clamped = Math.min(Math.max(Math.round(totalMinutes), 0), 23 * 60 + 55);
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

function resolveAlertLimit(options = {}) {
  const raw = options.alertLimit !== undefined ? options.alertLimit : process.env.DEMO_LIVE_ALERT_LIMIT;
  if (raw === undefined || raw === null || raw === '') return null;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 50) {
    throw new Error('Invalid --alert-limit value. Must be an integer between 1 and 50.');
  }
  return parsed;
}

const DEMO_PREFIX = 'DEMO - ';
const DEMO_USER_EMAIL = 'demo@travenic.com';
const DEFAULT_DEMO_LAT = 27.3314;
const DEFAULT_DEMO_LNG = 88.6138;

function resolveAnchorCoordinates(options = {}) {
  const hasLat = options.lat !== undefined && options.lat !== null && options.lat !== '';
  const hasLng = options.lng !== undefined && options.lng !== null && options.lng !== '';

  if (!hasLat && !hasLng) {
    return { lat: DEFAULT_DEMO_LAT, lng: DEFAULT_DEMO_LNG, customWalkable: false };
  }
  if (!hasLat || !hasLng) {
    throw new Error('Provide both --lat and --lng together when seeding custom demo coordinates.');
  }

  const lat = Number(options.lat);
  const lng = Number(options.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Error('Invalid coordinates: lat must be between -90 and 90, lng between -180 and 180.');
  }
  if (lat === 0 && lng === 0) {
    throw new Error('Impossible coordinates (0, 0) cannot be used for demo seeding.');
  }
  return { lat, lng, customWalkable: true };
}

function parseCliFlag(args, flagName) {
  const eqPrefix = `--${flagName}=`;
  const eqArg = args.find((a) => a.startsWith(eqPrefix));
  if (eqArg) return eqArg.slice(eqPrefix.length).trim();

  const idx = args.indexOf(`--${flagName}`);
  if (idx !== -1 && idx + 1 < args.length) {
    return String(args[idx + 1]).trim();
  }
  return undefined;
}

function isTodayUtcBounds(baseDate = new Date()) {
  const today = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);
  const utcDay = new Date(Date.UTC(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate()));
  return { today, tomorrow, utcDay };
}

async function deleteDemoData(db = prisma) {
  const demoUsers = await db.user.findMany({
    where: {
      OR: [
        { isDemo: true },
        { email: { equals: DEMO_USER_EMAIL, mode: 'insensitive' } },
      ],
    },
    select: { id: true },
  });
  const demoUserIds = demoUsers.map((u) => u.id);

  const demoTrips = await db.trip.findMany({
    where: {
      OR: [
        { isDemo: true },
        { title: { startsWith: DEMO_PREFIX } },
        ...(demoUserIds.length ? [{ userId: { in: demoUserIds } }] : []),
      ],
    },
    select: { id: true },
  });
  const demoTripIds = demoTrips.map((t) => t.id);

  if (demoUserIds.length) {
    await db.devicePushToken.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.tripLiveLocation.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.vtmPlanSnapshot.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.notification.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.analyticsEvent.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.spotVisit.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.spotReview.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.tripPass.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.booking.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.payment.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.expense.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.cartItem.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.tripNote.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.tripMember.deleteMany({ where: { userId: { in: demoUserIds } } });
    await db.travelerDNAProfile.deleteMany({ where: { userId: { in: demoUserIds } } });
  }

  const deletedTrips = await db.trip.deleteMany({
    where: {
      OR: [
        { id: { in: demoTripIds } },
        ...(demoUserIds.length ? [{ userId: { in: demoUserIds } }] : []),
      ],
    },
  });

  const deletedPlaces = await db.place.deleteMany({
    where: { OR: [{ isDemo: true }, { name: { startsWith: DEMO_PREFIX } }] },
  });
  const deletedExclusives = await db.exclusiveListing.deleteMany({
    where: { OR: [{ isDemo: true }, { name: { startsWith: DEMO_PREFIX } }] },
  });
  const deletedActivities = await db.activity.deleteMany({
    where: { OR: [{ isDemo: true }, { name: { startsWith: DEMO_PREFIX } }] },
  });
  const deletedSpots = await db.travelSpot.deleteMany({
    where: { OR: [{ isDemo: true }, { name: { startsWith: DEMO_PREFIX } }] },
  });
  const deletedZones = await db.zone.deleteMany({
    where: { OR: [{ isDemo: true }, { name: { startsWith: DEMO_PREFIX } }] },
  });
  const deletedDestinations = await db.destination.deleteMany({
    where: { OR: [{ isDemo: true }, { name: { startsWith: DEMO_PREFIX } }] },
  });
  const deletedStates = await db.state.deleteMany({
    where: { OR: [{ isDemo: true }, { name: { startsWith: DEMO_PREFIX } }, { code: 'DM' }] },
  });
  const deletedUsers = await db.user.deleteMany({
    where: {
      OR: [
        { isDemo: true },
        { email: { equals: DEMO_USER_EMAIL, mode: 'insensitive' } },
      ],
    },
  });

  return {
    deletedTrips: deletedTrips.count,
    deletedPlaces: deletedPlaces.count,
    deletedExclusives: deletedExclusives.count,
    deletedActivities: deletedActivities.count,
    deletedSpots: deletedSpots.count,
    deletedZones: deletedZones.count,
    deletedDestinations: deletedDestinations.count,
    deletedStates: deletedStates.count,
    deletedUsers: deletedUsers.count,
  };
}

async function seedDemoData(options = {}) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed demo data when NODE_ENV === production.');
  }

  const anchor = resolveAnchorCoordinates(options);
  const startTimeMinutes = parseStartTimeMinutes(options.startTime);
  const alertLimit = resolveAlertLimit(options);
  const rawPassword = resolveDemoPassword(options);
  const db = options.prisma || prisma;
  await deleteDemoData(db);

  // Offsets ~480-580m between itinerary stops when centered around user's office (--lat/--lng)
  // so 200m stop geofences stay non-overlapping while remaining comfortable 5-7 min walks.
  const pt = (defaultLat, defaultLng, walkDLat, walkDLng) =>
    anchor.customWalkable
      ? { latitude: Number((anchor.lat + walkDLat).toFixed(6)), longitude: Number((anchor.lng + walkDLng).toFixed(6)) }
      : { latitude: defaultLat, longitude: defaultLng };

  const now = options.now ? new Date(options.now) : new Date();
  const { today, tomorrow, utcDay } = isTodayUtcBounds(now);
  const passwordHash = await bcrypt.hash(rawPassword, 12);

  const demoUser = await db.user.create({
    data: {
      fullName: 'DEMO - Aarav Traveler',
      email: DEMO_USER_EMAIL,
      passwordHash,
      role: 'TRAVELER',
      plan: 'PRO',
      isVerified: true,
      isProfileComplete: true,
      isDemo: true,
      locationConsentGranted: true,
      locationConsentAt: now,
      locationConsentVersion: '2026-12-v1',
      dna: {
        preferences: { diet: 'veg' },
        ...(alertLimit && process.env.NODE_ENV !== 'production'
          ? { demoConfig: { liveAlertLimit: alertLimit } }
          : {}),
      },
    },
  });

  const demoState = await db.state.create({
    data: {
      name: 'DEMO - Eastern Hills',
      code: 'DM',
      country: 'India',
      description: 'Demo mountain state for safe end-to-end VTM Live testing.',
      isDemo: true,
    },
  });

  const demoDestination = await db.destination.create({
    data: {
      name: 'DEMO - Sunridge Valley',
      slug: 'demo-sunridge-valley',
      type: 'city',
      avgDays: 2,
      priorityScore: 9,
      description: 'DEMO - Complete valley city with heritage fort, viewpoints, markets, hospitals, ATMs, pharmacies, and midnight-crossing cafes.',
      stateId: demoState.id,
      isDemo: true,
    },
  });

  const centralZone = await db.zone.create({
    data: {
      name: 'DEMO - Central Plaza',
      destinationId: demoDestination.id,
      isDemo: true,
    },
  });

  const riversideZone = await db.zone.create({
    data: {
      name: 'DEMO - Riverside Walk',
      destinationId: demoDestination.id,
      isDemo: true,
    },
  });

  // Coordinates centered around anchor (default Gangtok or user's --lat/--lng office point)
  const fortCoords = pt(27.3314, 88.6138, 0, 0);
  const viewpointCoords = pt(27.3450, 88.6250, 0.0046, 0.0018);
  const marketCoords = pt(27.3220, 88.6050, -0.0046, 0.0016);
  const nightCoords = pt(27.3330, 88.6160, 0.0012, -0.0050);
  const museumCoords = pt(27.3280, 88.6120, -0.0032, -0.0034);
  const watchtowerCoords = pt(27.3380, 88.6190, 0.0052, -0.0022);

  const fortSpot = await db.travelSpot.create({
    data: {
      name: 'DEMO - Heritage Fort',
      slug: 'demo-heritage-fort',
      description: 'DEMO - Hilltop 17th-century sandstone fort overlooking Sunridge Valley.',
      type: 'heritage' === 'heritage' ? 'temple' : 'temple',
      latitude: fortCoords.latitude,
      longitude: fortCoords.longitude,
      visitDurationMinutes: 90,
      recommendedVisitSlot: 'morning',
      openingTime: '09:00',
      closingTime: '18:00',
      closedDays: ['Monday'],
      entryFee: 100,
      travelTips: 'DEMO - Carry water and climb the east bastion before noon for valley panorama.',
      scamWarning: 'DEMO - Official ticket counter is at the East Gate only.',
      destinationId: demoDestination.id,
      zoneId: centralZone.id,
      isDemo: true,
    },
  });

  const viewpointSpot = await db.travelSpot.create({
    data: {
      name: 'DEMO - Cloudtop Viewpoint',
      slug: 'demo-cloudtop-viewpoint',
      description: 'DEMO - Scenic ridge lookout for sunrise and valley mist.',
      type: 'viewpoint',
      latitude: viewpointCoords.latitude,
      longitude: viewpointCoords.longitude,
      visitDurationMinutes: 60,
      recommendedVisitSlot: 'morning',
      openingTime: '06:00',
      closingTime: '20:00',
      closedDays: ['none'],
      entryFee: 50,
      travelTips: 'DEMO - Clear skies best between 06:30 and 11:30.',
      destinationId: demoDestination.id,
      zoneId: centralZone.id,
      isDemo: true,
    },
  });

  const marketSpot = await db.travelSpot.create({
    data: {
      name: 'DEMO - Riverside Market',
      slug: 'demo-riverside-market',
      description: 'DEMO - Pedestrian promenade with handloom stalls and local food.',
      type: 'market',
      latitude: marketCoords.latitude,
      longitude: marketCoords.longitude,
      visitDurationMinutes: 75,
      recommendedVisitSlot: 'afternoon',
      openingTime: '10:00',
      closingTime: '22:00',
      closedDays: ['none'],
      entryFee: 0,
      travelTips: 'DEMO - Most artisan workshops open after 14:00.',
      destinationId: demoDestination.id,
      zoneId: riversideZone.id,
      isDemo: true,
    },
  });

  const nightSpot = await db.travelSpot.create({
    data: {
      name: 'DEMO - Night Bazaar Plaza',
      slug: 'demo-night-bazaar-plaza',
      description: 'DEMO - Illuminated evening cultural square open past midnight.',
      type: 'market',
      latitude: nightCoords.latitude,
      longitude: nightCoords.longitude,
      visitDurationMinutes: 60,
      recommendedVisitSlot: 'evening',
      openingTime: '18:00',
      closingTime: '02:00',
      openingHours: {
        mon: '18:00-02:00',
        tue: '18:00-02:00',
        wed: '18:00-02:00',
        thu: '18:00-02:00',
        fri: '18:00-02:00',
        sat: '18:00-02:00',
        sun: '18:00-02:00',
      },
      closedDays: ['none'],
      entryFee: 0,
      travelTips: 'DEMO - Live folk music runs until 01:30.',
      destinationId: demoDestination.id,
      zoneId: centralZone.id,
      isDemo: true,
    },
  });

  const museumSpot = await db.travelSpot.create({
    data: {
      name: 'DEMO - Valley Museum',
      slug: 'demo-valley-museum',
      description: 'DEMO - Indoor folk art and natural history gallery (great backup when raining or late).',
      type: 'museum',
      latitude: museumCoords.latitude,
      longitude: museumCoords.longitude,
      visitDurationMinutes: 60,
      recommendedVisitSlot: 'afternoon',
      openingTime: '09:30',
      closingTime: '17:30',
      closedDays: ['Tuesday'],
      entryFee: 80,
      travelTips: 'DEMO - Last entry is 17:00.',
      destinationId: demoDestination.id,
      zoneId: riversideZone.id,
      isDemo: true,
    },
  });

  const unconfirmedHoursSpot = await db.travelSpot.create({
    data: {
      name: 'DEMO - Old Watchtower Overlook',
      slug: 'demo-old-watchtower',
      description: 'DEMO - Open ridge ruin without formal gate timings.',
      type: 'viewpoint',
      latitude: watchtowerCoords.latitude,
      longitude: watchtowerCoords.longitude,
      visitDurationMinutes: 45,
      recommendedVisitSlot: 'anytime',
      openingTime: null,
      closingTime: null,
      closedDays: [],
      entryFee: 0,
      destinationId: demoDestination.id,
      zoneId: centralZone.id,
      isDemo: true,
    },
  });

  const demoActivity = await db.activity.create({
    data: {
      name: 'DEMO - Riverside Craft & Tea Walk',
      description: 'DEMO - 60-minute guided evening walk through local workshops and tea rooms.',
      price: 450,
      isBookable: true,
      durationMinutes: 60,
      difficulty: 'Easy',
      travelSpotId: marketSpot.id,
      isDemo: true,
    },
  });

  const verifiedAt = now;
  const fullWeekHours = (range) => ({
    mon: range,
    tue: range,
    wed: range,
    thu: range,
    fri: range,
    sat: range,
    sun: range,
  });

  await db.place.createMany({
    data: [
      {
        name: 'DEMO - Himalayan Kitchen',
        category: 'food',
        destinationId: demoDestination.id,
        zoneId: centralZone.id,
        ...pt(27.3322, 88.6145, 0.0012, 0.0009),
        address: 'DEMO - Central Plaza Lane 2',
        phone: '+91-90000-11111',
        openingHours: fullWeekHours('08:00-23:00'),
        open24Hours: false,
        priceForOne: 250,
        dietTags: ['veg'],
        source: 'demo_seed',
        verifiedAt,
        isActive: true,
        isDemo: true,
      },
      {
        name: 'DEMO - Night Owl Momos',
        category: 'food',
        destinationId: demoDestination.id,
        zoneId: centralZone.id,
        ...pt(27.3328, 88.6152, 0.0018, -0.0012),
        address: 'DEMO - Bazaar Gate West',
        phone: '+91-90000-22222',
        openingHours: fullWeekHours('18:00-02:00'),
        open24Hours: false,
        priceForOne: 150,
        dietTags: ['veg', 'vegan'],
        source: 'demo_seed',
        verifiedAt,
        isActive: true,
        isDemo: true,
      },
      {
        name: 'DEMO - Ridge Tea Stall',
        category: 'food',
        destinationId: demoDestination.id,
        zoneId: centralZone.id,
        ...pt(27.3435, 88.6240, 0.0038, 0.0014),
        address: 'DEMO - Viewpoint Steps',
        openingHours: null,
        open24Hours: false,
        priceForOne: 80,
        dietTags: [],
        source: 'demo_seed',
        verifiedAt,
        isActive: true,
        isDemo: true,
      },
      {
        name: 'DEMO - State Bank ATM',
        category: 'atm',
        destinationId: demoDestination.id,
        zoneId: centralZone.id,
        ...pt(27.3318, 88.6140, -0.0009, 0.0011),
        address: 'DEMO - Mall Chowk',
        open24Hours: true,
        source: 'demo_seed',
        verifiedAt,
        isActive: true,
        isDemo: true,
      },
      {
        name: 'DEMO - Valley District Hospital',
        category: 'hospital',
        destinationId: demoDestination.id,
        zoneId: centralZone.id,
        ...pt(27.3290, 88.6115, -0.0022, -0.0018),
        address: 'DEMO - Hospital Hill Road',
        phone: '112',
        open24Hours: true,
        source: 'demo_seed',
        verifiedAt,
        isActive: true,
        isDemo: true,
      },
      {
        name: 'DEMO - MedPlus Care Pharmacy',
        category: 'pharmacy',
        destinationId: demoDestination.id,
        zoneId: centralZone.id,
        ...pt(27.3305, 88.6130, -0.0011, -0.0009),
        address: 'DEMO - Station Crossing',
        phone: '+91-90000-33333',
        open24Hours: true,
        source: 'demo_seed',
        verifiedAt,
        isActive: true,
        isDemo: true,
      },
      {
        name: 'DEMO - Hilltop Fuel Pump',
        category: 'fuel',
        destinationId: demoDestination.id,
        zoneId: riversideZone.id,
        ...pt(27.3250, 88.6090, -0.0034, 0.0024),
        address: 'DEMO - NH Bypass',
        openingHours: fullWeekHours('06:00-23:00'),
        open24Hours: false,
        source: 'demo_seed',
        verifiedAt,
        isActive: true,
        isDemo: true,
      },
      {
        name: 'DEMO - Plaza Public Restroom',
        category: 'toilet',
        destinationId: demoDestination.id,
        zoneId: centralZone.id,
        ...pt(27.3319, 88.6143, 0.0008, 0.0007),
        address: 'DEMO - Central Bus Bay',
        openingHours: fullWeekHours('06:00-22:00'),
        open24Hours: false,
        source: 'demo_seed',
        verifiedAt,
        isActive: true,
        isDemo: true,
      },
    ],
  });

  const bistroCoords = pt(27.3316, 88.6142, 0.0006, -0.0007);
  const demoExclusive = await db.exclusiveListing.create({
    data: {
      id: `demo-excl-${demoDestination.id.slice(0, 8)}`,
      name: 'DEMO - Partner Heritage Bistro',
      category: 'FOOD',
      destinationId: demoDestination.id,
      shortDescription: 'DEMO - Rooftop terrace overlooking Heritage Fort.',
      address: 'DEMO - Upper Plaza 12',
      latitude: bistroCoords.latitude,
      longitude: bistroCoords.longitude,
      openingHours: fullWeekHours('08:00-22:30'),
      open24Hours: false,
      price: '₹350',
      rating: 4.9,
      verifiedAt,
      isActive: true,
      isDemo: true,
      updatedAt: now,
    },
  });

  // Sample ONGOING trip for TODAY with Block itinerary + Paid Stay booking
  const demoTrip = await db.trip.create({
    data: {
      title: 'DEMO - Sunridge Valley Day Expedition',
      startDate: today,
      endDate: tomorrow,
      travelerCount: 2,
      travelStyle: 'Balanced',
      travelType: 'Cultural',
      status: 'ONGOING',
      userId: demoUser.id,
      stateId: demoState.id,
      destinationId: demoDestination.id,
      isDemo: true,
      destinations: {
        create: { destinationId: demoDestination.id, orderIndex: 0 },
      },
    },
  });

  await db.externalBooking.create({
    data: {
      tripId: demoTrip.id,
      userId: demoUser.id,
      type: 'HOTEL',
      platform: 'Direct',
      title: 'DEMO - Grand Ridge Stay',
      confirmationNo: 'DEMO-HTL-101',
      checkIn: today,
      checkOut: tomorrow,
      totalAmount: 4500,
      status: 'CONFIRMED',
      dayNumber: 1,
      notes: 'DEMO - Confirmed prepaid boutique hotel near Heritage Fort',
    },
  });

  await db.externalBooking.create({
    data: {
      tripId: demoTrip.id,
      userId: demoUser.id,
      type: 'EXPERIENCE',
      platform: 'Travenic',
      title: 'DEMO - Riverside Craft & Tea Walk',
      confirmationNo: 'DEMO-ACT-202',
      departureTime: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 15, 0, 0),
      totalAmount: 900,
      status: 'CONFIRMED',
      dayNumber: 1,
      notes: 'DEMO - Non-refundable guided group slot at Riverside Market (15:00)',
    },
  });

  await db.booking.create({
    data: {
      tripId: demoTrip.id,
      userId: demoUser.id,
      activityId: demoActivity.id,
      type: 'ACTIVITY',
      numberOfPersons: 2,
      totalAmount: 900,
      status: 'PAID',
      scheduledDate: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 15, 0, 0),
    },
  });

  const useWalkable6StopSchedule =
    startTimeMinutes !== null || anchor.customWalkable || options.allStops === true;

  let slotCreates;
  if (useWalkable6StopSchedule) {
    const baseMin = startTimeMinutes !== null ? startTimeMinutes : 9 * 60;
    const stepMin = 30; // 20 min stop + 10 min walk buffer
    const stopSpecs = [
      { spot: fortSpot, blockType: 'SPOT', meta: { isDemo: true } },
      { spot: viewpointSpot, blockType: 'SPOT', meta: { isDemo: true } },
      { spot: museumSpot, blockType: 'SPOT', meta: { isDemo: true } },
      { spot: marketSpot, blockType: 'ACTIVITY', meta: { paidBookingTitle: 'DEMO - Riverside Craft & Tea Walk', isDemo: true } },
      { spot: unconfirmedHoursSpot, blockType: 'SPOT', meta: { isDemo: true } },
      { spot: nightSpot, blockType: 'SPOT', meta: { isDemo: true } },
    ];

    const grouped = { MORNING: [], AFTERNOON: [], EVENING: [] };
    stopSpecs.forEach((spec, idx) => {
      const sMin = Math.min(baseMin + idx * stepMin, 23 * 60 + 35);
      const eMin = Math.min(sMin + 20, 23 * 60 + 55);
      const slotType = sMin < 12 * 60 ? 'MORNING' : sMin < 18 * 60 ? 'AFTERNOON' : 'EVENING';
      const prevSpot = idx > 0 ? stopSpecs[idx - 1].spot : null;
      grouped[slotType].push({
        blockType: spec.blockType,
        spotId: spec.spot.id,
        title: spec.spot.name,
        description: spec.spot.description,
        startTime: formatHm(sMin),
        endTime: formatHm(eMin),
        duration: Math.max(10, eMin - sMin),
        orderIndex: grouped[slotType].length,
        ...(prevSpot ? { fromSpotId: prevSpot.id, toSpotId: spec.spot.id, distanceKm: 0.55, travelTimeMinutes: 7 } : {}),
        metadata: { slot: slotType.toLowerCase(), ...spec.meta },
      });
    });

    const orderedSlotTypes = ['MORNING', 'AFTERNOON', 'EVENING'].filter((t) => grouped[t].length > 0);
    slotCreates = orderedSlotTypes.map((slotType, position) => ({
      slotType,
      startTime: grouped[slotType][0].startTime,
      endTime: grouped[slotType][grouped[slotType].length - 1].endTime,
      position,
      blocks: { create: grouped[slotType] },
    }));
  } else {
    slotCreates = [
      {
        slotType: 'MORNING',
        startTime: '09:00',
        endTime: '12:30',
        position: 0,
        blocks: {
          create: [
            {
              blockType: 'SPOT',
              spotId: fortSpot.id,
              title: fortSpot.name,
              description: fortSpot.description,
              startTime: '09:00',
              endTime: '10:30',
              duration: 90,
              orderIndex: 0,
              metadata: { slot: 'morning', isDemo: true },
            },
            {
              blockType: 'SPOT',
              spotId: viewpointSpot.id,
              title: viewpointSpot.name,
              description: viewpointSpot.description,
              startTime: '11:00',
              endTime: '12:30',
              duration: 90,
              orderIndex: 1,
              fromSpotId: fortSpot.id,
              toSpotId: viewpointSpot.id,
              distanceKm: 1.9,
              travelTimeMinutes: 8,
              metadata: { slot: 'morning', isDemo: true },
            },
          ],
        },
      },
      {
        slotType: 'AFTERNOON',
        startTime: '14:30',
        endTime: '16:30',
        position: 1,
        blocks: {
          create: [
            {
              blockType: 'ACTIVITY',
              spotId: marketSpot.id,
              title: marketSpot.name,
              description: marketSpot.description,
              startTime: '14:30',
              endTime: '16:00',
              duration: 90,
              orderIndex: 0,
              fromSpotId: viewpointSpot.id,
              toSpotId: marketSpot.id,
              distanceKm: 3.2,
              travelTimeMinutes: 12,
              metadata: { slot: 'afternoon', paidBookingTitle: 'DEMO - Riverside Craft & Tea Walk', isDemo: true },
            },
          ],
        },
      },
      {
        slotType: 'EVENING',
        startTime: '18:30',
        endTime: '20:30',
        position: 2,
        blocks: {
          create: [
            {
              blockType: 'SPOT',
              spotId: nightSpot.id,
              title: nightSpot.name,
              description: nightSpot.description,
              startTime: '18:30',
              endTime: '20:00',
              duration: 90,
              orderIndex: 0,
              fromSpotId: marketSpot.id,
              toSpotId: nightSpot.id,
              distanceKm: 1.7,
              travelTimeMinutes: 7,
              metadata: { slot: 'evening', isDemo: true },
            },
          ],
        },
      },
    ];
  }

  const demoDay = await db.itineraryDay.create({
    data: {
      tripId: demoTrip.id,
      dayNumber: 1,
      date: utcDay,
      destinationId: demoDestination.id,
      newSlots: {
        create: slotCreates,
      },
    },
  });

  // Also link optional extra email user if requested via --user=email
  let attachedTripId = null;
  if (options.attachEmail) {
    const extraUser = await db.user.findUnique({ where: { email: options.attachEmail } });
    if (extraUser) {
      await db.tripMember.create({
        data: { tripId: demoTrip.id, userId: extraUser.id, role: 'EDITOR' },
      });
      attachedTripId = demoTrip.id;
    }
  }

  return {
    demoUser: { id: demoUser.id, email: DEMO_USER_EMAIL },
    anchorCoordinates: { lat: anchor.lat, lng: anchor.lng, customWalkable: anchor.customWalkable },
    startTime: startTimeMinutes !== null ? formatHm(startTimeMinutes) : (useWalkable6StopSchedule ? '09:00' : 'default'),
    liveAlertLimitConfigured: alertLimit && process.env.NODE_ENV !== 'production' ? alertLimit : 3,
    scheduledBlocksCount: slotCreates.reduce((s, sl) => s + sl.blocks.create.length, 0),
    demoStateId: demoState.id,
    demoDestinationId: demoDestination.id,
    demoTripId: demoTrip.id,
    demoDayId: demoDay.id,
    demoActivityId: demoActivity.id,
    demoExclusiveId: demoExclusive.id,
    unconfirmedHoursSpotId: unconfirmedHoursSpot.id,
    museumSpotId: museumSpot.id,
    spotsCreated: 6,
    placesCreated: 8,
    attachedTripId,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const isClean = args.includes('--clean') || args.includes('clean');
  const attachEmail = parseCliFlag(args, 'user') || null;
  const lat = parseCliFlag(args, 'lat');
  const lng = parseCliFlag(args, 'lng');
  const startTime = parseCliFlag(args, 'start-time');
  const alertLimit = parseCliFlag(args, 'alert-limit');

  (async () => {
    try {
      if (isClean) {
        const res = await deleteDemoData();
        console.log('Deleted all demo data and demo@travenic.com cleanly:', JSON.stringify(res, null, 2));
      } else {
        const res = await seedDemoData({ attachEmail, lat, lng, startTime, alertLimit });
        console.log('Seeded demo data cleanly (enable DEMO_MODE=true in dev to view):', JSON.stringify(res, null, 2));
      }
      await prisma.$disconnect();
    } catch (err) {
      console.error('Demo script failed:', err.message);
      await prisma.$disconnect();
      process.exit(1);
    }
  })();
}

module.exports = {
  DEMO_PREFIX,
  DEMO_USER_EMAIL,
  seedDemoData,
  deleteDemoData,
};
