const { z } = require('zod');

// ---------- Destination ----------
const createDestinationSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  description: z.string().optional(),
  heroImage: z.string().url().optional().nullable(),
  budgetInfo: z.string().optional().nullable(),
  checklistInfo: z.string().optional().nullable(),
  hubInfo: z.string().optional().nullable(),
  stateId: z.string().uuid('Invalid state ID'),
});

// ---------- Travel Spot ----------
const createTravelSpotSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  slug: z.string().min(2, 'Slug must be at least 2 characters'),
  description: z.string().optional().nullable(),
  type: z.enum(['waterfall', 'viewpoint', 'cave', 'market', 'lake', 'village', 'museum', 'trek', 'temple', 'park']).optional().default('park'),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  visitDurationMinutes: z.number().int().positive('Visit duration must be positive'),
  recommendedVisitSlot: z.enum(['morning', 'afternoon', 'evening', 'anytime']).optional().default('anytime'),
  priorityScore: z.number().int().min(1).max(10).default(5),
  openingTime: z.string().regex(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, 'Invalid time format (HH:mm)').optional().nullable(),
  closingTime: z.string().regex(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, 'Invalid time format (HH:mm)').optional().nullable(),
  openingHours: z.any().optional().nullable(),
  open24Hours: z.boolean().optional().default(false),
  closedDays: z.array(z.string()).optional().default([]),
  bestMonths: z.string().optional().nullable(),
  difficultyLevel: z.enum(['easy', 'moderate', 'hard']).optional().default('easy'),
  walkingRequiredMinutes: z.number().int().nonnegative().optional().default(0),
  tags: z.array(z.string()).optional().default([]),
  suitableFor: z.array(z.string()).optional().default([]),
  entryFee: z.number().int().nonnegative().optional().default(0),
  travelTips: z.string().optional().nullable(),
  moneySavingTip: z.string().optional().nullable(),
  scamWarning: z.string().optional().nullable(),
  localTransportInfo: z.string().optional().nullable(),
  imageUrl: z.string().url().optional().nullable(),
  galleryUrls: z.array(z.string().url()).optional().default([]),
  aiSummary: z.string().optional().nullable(),
  physicalEffort: z.number().int().min(1).max(10).optional().default(5),
  mentalEffort: z.number().int().min(1).max(10).optional().default(5),
  popularity: z.number().min(0).max(10).optional().default(5),
  uniqueness: z.number().min(0).max(10).optional().default(5),
  destinationId: z.string().uuid('Invalid destination ID'),
  zoneId: z.string().uuid('Invalid zone ID').optional().nullable(),
});

// ---------- Activity ----------
const createActivitySchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  description: z.string().optional(),
  price: z.number().nonnegative('Price cannot be negative'),
  isBookable: z.boolean().optional().default(true),
  durationMinutes: z.number().int().positive().optional().default(60),
  difficulty: z.string().optional().default("Moderate"),
  imageUrl: z.string().url().optional().nullable(),
  travelSpotId: z.string().uuid('Invalid travel spot ID'),
});

// ---------- Trip ----------
const createTripSchema = z.object({
  title: z.string().min(2, 'Title must be at least 2 characters').optional().or(z.literal("")),
  state_id: z.string().uuid('Invalid state ID').optional().or(z.literal("")),
  destination_id: z.string().uuid('Invalid destination ID').optional().or(z.literal("")),
  destination_ids: z.array(z.string().uuid('Invalid destination ID')).optional(),
  start_date: z.string().refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid start_date format' }),
  end_date: z.string().refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid end_date format' }),
  traveler_count: z.number().int().positive().optional().default(1),
  starting_city: z.string().optional().or(z.literal("")),
  travel_style: z.string().optional().default("Balanced"),
  travel_type: z.string().optional().default("Adventure"),
  start_details: z.object({
    mode: z.enum(['flight', 'train', 'bus', 'car']).default('car'),
    from_location: z.string().min(1, 'From location is required'),
    to_location: z.string().min(1, 'To location is required'),
    arrival_time: z.string().refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid arrival_time format' }),
    departure_time: z.string().refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid departure_time format' }).optional().nullable(),
    notes: z.string().optional().nullable(),
  }).optional(),
  end_details: z.object({
    mode: z.enum(['flight', 'train', 'bus', 'car']).default('car'),
    from_location: z.string().min(1, 'From location is required'),
    to_location: z.string().min(1, 'To location is required'),
    departure_time: z.string().refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid departure_time format' }),
    arrival_time: z.string().refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid arrival_time format' }).optional().nullable(),
    notes: z.string().optional().nullable(),
  }).optional(),
});

// ---------- Booking ----------
const createBookingSchema = z.object({
  tripId: z.string().uuid('Invalid trip ID').optional().nullable(),
  activityId: z.string().uuid('Invalid activity ID').optional().nullable(),
  numberOfPersons: z.number().int().positive('Number of persons must be positive'),
}).refine(data => data.tripId || data.activityId, {
  message: "Either tripId or activityId must be provided",
  path: ["tripId"],
});

// ---------- Itinerary ----------
const addItineraryItemSchema = z.object({
  tripDayId: z.string().uuid('Invalid trip day ID'),
  travelSpotId: z.string().uuid('Invalid travel spot ID').optional().nullable(),
  activityId: z.string().uuid('Invalid activity ID').optional().nullable(),
  startTime: z.string().regex(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, 'Invalid time format (HH:mm)'),
  endTime: z.string().regex(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, 'Invalid time format (HH:mm)'),
  notes: z.string().optional(),
}).refine(data => data.travelSpotId || data.activityId, {
  message: "Either travelSpotId or activityId must be provided",
  path: ["travelSpotId"],
});

const reorderItinerarySchema = z.object({
  items: z.array(z.object({
    id: z.string().uuid('Invalid itinerary item ID'),
    orderIndex: z.number().int().nonnegative(),
  })).min(1),
});

module.exports = {
  createDestinationSchema,
  createTravelSpotSchema,
  createActivitySchema,
  createTripSchema,
  createBookingSchema,
  addItineraryItemSchema,
  reorderItinerarySchema,
};
