const prisma = require('../config/database');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');
const { syncExpiredTrips } = require('../utils/tripLifecycle');
const { checkTripFeatureAccess } = require('../services/entitlement.service');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 1: REAL DASHBOARD STATS                                    ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function getDashboardStats(req, res) {
  try {
    const userId = req.user.userId;
    await syncExpiredTrips({ userId });

    const [totalTrips, completedTrips, ongoingTrips, spotVisitCount, statesExplored, aiGenerations, totalNotes] = await Promise.all([
      prisma.trip.count({ where: { userId } }),
      prisma.trip.count({ where: { userId, status: 'COMPLETED' } }),
      prisma.trip.count({ where: { userId, status: 'ONGOING' } }),
      prisma.spotVisit.count({ where: { userId } }),
      prisma.trip.findMany({
        where: { userId },
        select: { stateId: true },
        distinct: ['stateId'],
      }),
      prisma.aIGenerationLog.count({ where: { userId } }),
      prisma.tripNote.count({ where: { userId } }),
    ]);

    // Calculate total days traveled
    const trips = await prisma.trip.findMany({
      where: { userId, status: { in: ['COMPLETED', 'ONGOING'] } },
      select: { startDate: true, endDate: true },
    });
    const daysTraveled = trips.reduce((sum, t) => {
      const days = Math.ceil((new Date(t.endDate) - new Date(t.startDate)) / (1000 * 60 * 60 * 24));
      return sum + Math.max(days, 0);
    }, 0);

    return res.json({
      totalTrips,
      completedTrips,
      ongoingTrips,
      spotsVisited: spotVisitCount,
      statesExplored: statesExplored.filter(s => s.stateId).length,
      daysTraveled,
      aiGenerations,
      totalNotes,
    });
  } catch (error) {
    logger.error('getDashboardStats error:', error);
    return res.status(500).json({ error: 'Failed to load stats.' });
  }
}

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 2: SPOT VISITED TOGGLE + TRIP PROGRESS                     ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function toggleSpotVisit(req, res) {
  try {
    const userId = req.user.userId;
    const { spotId, tripId, tripDayId } = req.body;

    if (!spotId) return res.status(400).json({ error: 'spotId required' });

    const existing = await prisma.spotVisit.findFirst({
      where: { userId, spotId, tripId: tripId || null },
    });

    if (existing) {
      await prisma.spotVisit.delete({ where: { id: existing.id } });
      return res.json({ visited: false, message: 'Spot unmarked.' });
    }

    await prisma.spotVisit.create({
      data: { userId, spotId, tripId, tripDayId },
    });

    return res.json({ visited: true, message: 'Spot marked as visited!' });
  } catch (error) {
    logger.error('toggleSpotVisit error:', error);
    return res.status(500).json({ error: 'Failed to toggle visit.' });
  }
}

async function getTripProgress(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId } = req.params;

    // Get all spots in this trip's itinerary
    const tripBlocks = await prisma.block.findMany({
      where: {
        slot: { day: { tripId } },
        blockType: 'SPOT',
        spotId: { not: null },
      },
      select: { spotId: true },
    });

    const totalSpots = new Set(tripBlocks.map(b => b.spotId)).size;

    // Get visited spots for this trip
    const visitedSpots = await prisma.spotVisit.findMany({
      where: { userId, tripId },
      select: { spotId: true },
    });

    const visitedSet = new Set(visitedSpots.map(v => v.spotId));

    return res.json({
      totalSpots,
      visitedCount: visitedSet.size,
      percentage: totalSpots > 0 ? Math.round((visitedSet.size / totalSpots) * 100) : 0,
      visitedSpotIds: Array.from(visitedSet),
    });
  } catch (error) {
    logger.error('getTripProgress error:', error);
    return res.status(500).json({ error: 'Failed to get progress.' });
  }
}

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 3: TRIP SHARE LINK                                         ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function createShareLink(req, res) {
  try {
    const userId = req.user.userId;
    const { tripId } = req.params;

    const trip = await prisma.trip.findFirst({ where: { id: tripId, userId } });
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    const featureGate = await checkTripFeatureAccess(userId, tripId, 'Live Trip Share Link');
    if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

    // Generate unique token
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    await prisma.tripShareToken.create({
      data: { tripId, token, expiresAt },
    });

    const shareUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/shared/trip/${token}`;

    return res.json({ shareUrl, token, expiresAt });
  } catch (error) {
    logger.error('createShareLink error:', error);
    return res.status(500).json({ error: 'Failed to create share link.' });
  }
}

async function getSharedTrip(req, res) {
  try {
    const { token } = req.params;

    const shareToken = await prisma.tripShareToken.findUnique({ where: { token } });
    if (!shareToken || new Date() > shareToken.expiresAt) {
      return res.status(404).json({ error: 'Share link expired or invalid.' });
    }

    const trip = await prisma.trip.findUnique({
      where: { id: shareToken.tripId },
      include: {
        destination: true,
        destinations: {
          include: { destination: true },
          orderBy: { orderIndex: 'asc' },
        },
        tripDays: {
          orderBy: { dayNumber: 'asc' },
          include: {
            itineraryItems: {
              orderBy: { orderIndex: 'asc' },
              include: { travelSpot: true },
            },
          },
        },
        itineraryDays: {
          orderBy: { dayNumber: 'asc' },
          include: {
            destination: true,
            newSlots: {
              orderBy: { position: 'asc' },
              include: {
                blocks: {
                  orderBy: { orderIndex: 'asc' },
                  include: { spot: true },
                },
              },
            },
          },
        },
      },
    });

    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    return res.json({ trip });
  } catch (error) {
    logger.error('getSharedTrip error:', error);
    return res.status(500).json({ error: 'Failed to load shared trip.' });
  }
}

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 4: FORGOT PASSWORD                                         ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function forgotPassword(req, res) {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email required.' });

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      // Don't reveal if user exists
      return res.json({ message: 'If the email exists, a reset link has been sent.' });
    }

    if (user.isGoogleUser && !user.passwordHash) {
      return res.status(400).json({ error: 'This account uses Google login. Please sign in with Google.' });
    }

    // Generate reset token
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    // Invalidate old tokens
    await prisma.passwordResetToken.updateMany({
      where: { email, used: false },
      data: { used: true },
    });

    await prisma.passwordResetToken.create({
      data: { email, token, expiresAt },
    });

    const resetUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/reset-password?token=${token}`;

    // Log the reset URL (in production, send via email service like Resend/SendGrid)
    logger.info(`Password reset link for ${email}: ${resetUrl}`);

    // TODO: Send email via Resend/Nodemailer
    const { sendPasswordResetEmail } = require('../utils/email');
    await sendPasswordResetEmail(email, resetUrl);

    const response = { message: 'If the email exists, a reset link has been sent.' };
    return res.json(response);
  } catch (error) {
    logger.error('forgotPassword error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

async function resetPassword(req, res) {
  try {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
      return res.status(400).json({ error: 'Token and new password required.' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const resetToken = await prisma.passwordResetToken.findUnique({ where: { token } });
    if (!resetToken || resetToken.used || new Date() > resetToken.expiresAt) {
      return res.status(400).json({ error: 'Invalid or expired reset token.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    await prisma.$transaction([
      prisma.user.update({
        where: { email: resetToken.email },
        data: { passwordHash },
      }),
      prisma.passwordResetToken.update({
        where: { id: resetToken.id },
        data: { used: true },
      }),
    ]);

    return res.json({ message: 'Password reset successfully. You can now login.' });
  } catch (error) {
    logger.error('resetPassword error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 5: REAL WEATHER (OpenWeatherMap free tier alternative)      ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function getRealWeather(req, res) {
  try {
    const { lat, lng } = req.query;
    if (!lat || !lng) return res.status(400).json({ error: 'lat and lng required.' });

    // Use Open-Meteo (completely free, no API key needed!)
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto`;

    const axios = require('axios');
    const response = await axios.get(url, { timeout: 5000 });
    const current = response.data.current;

    // WMO Weather code mapping
    const weatherCodes = {
      0: { condition: 'Clear Sky', icon: '01d', description: 'Perfect for exploration' },
      1: { condition: 'Mainly Clear', icon: '02d', description: 'Great weather ahead' },
      2: { condition: 'Partly Cloudy', icon: '03d', description: 'Comfortable sightseeing weather' },
      3: { condition: 'Overcast', icon: '04d', description: 'Cool and cloudy' },
      45: { condition: 'Foggy', icon: '50d', description: 'Reduced visibility, be cautious' },
      48: { condition: 'Rime Fog', icon: '50d', description: 'Foggy conditions, stay warm' },
      51: { condition: 'Light Drizzle', icon: '09d', description: 'Carry an umbrella' },
      53: { condition: 'Moderate Drizzle', icon: '09d', description: 'Rain gear recommended' },
      55: { condition: 'Dense Drizzle', icon: '09d', description: 'Indoor activities might be better' },
      61: { condition: 'Slight Rain', icon: '10d', description: 'Light rain, umbrella needed' },
      63: { condition: 'Moderate Rain', icon: '10d', description: 'Expect rain, plan accordingly' },
      65: { condition: 'Heavy Rain', icon: '10d', description: 'Heavy rain, indoor spots recommended' },
      71: { condition: 'Slight Snow', icon: '13d', description: 'Light snowfall, dress warmly' },
      73: { condition: 'Moderate Snow', icon: '13d', description: 'Snowing, winter gear essential' },
      75: { condition: 'Heavy Snow', icon: '13d', description: 'Heavy snowfall, travel may be affected' },
      80: { condition: 'Rain Showers', icon: '09d', description: 'Intermittent showers' },
      81: { condition: 'Moderate Showers', icon: '09d', description: 'Frequent rain showers' },
      82: { condition: 'Violent Showers', icon: '11d', description: 'Severe rain, stay indoors' },
      95: { condition: 'Thunderstorm', icon: '11d', description: 'Thunderstorms, avoid open areas' },
      96: { condition: 'Thunderstorm + Hail', icon: '11d', description: 'Dangerous weather, stay safe' },
    };

    const code = current.weather_code;
    const weather = weatherCodes[code] || { condition: 'Unknown', icon: '01d', description: 'Check locally' };

    return res.json({
      temp: Math.round(current.temperature_2m),
      condition: weather.condition,
      humidity: current.relative_humidity_2m,
      windSpeed: Math.round(current.wind_speed_10m),
      icon: weather.icon,
      description: weather.description,
      weatherCode: code,
    });
  } catch (error) {
    logger.error('getRealWeather error:', error);
    // Fallback to a reasonable default rather than failing
    return res.json({
      temp: 28,
      condition: 'Pleasant',
      humidity: 55,
      windSpeed: 8,
      icon: '02d',
      description: 'Weather data temporarily unavailable',
    });
  }
}

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 6: TRIP CHECKLIST / PACKING LIST                           ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function getChecklist(req, res) {
  try {
    const { tripId } = req.params;
    const items = await prisma.tripChecklist.findMany({
      where: { tripId },
      orderBy: [{ category: 'asc' }, { createdAt: 'asc' }],
    });

    const checked = items.filter(i => i.isChecked).length;
    return res.json({ items, total: items.length, checked, percentage: items.length > 0 ? Math.round((checked / items.length) * 100) : 0 });
  } catch (error) {
    logger.error('getChecklist error:', error);
    return res.status(500).json({ error: 'Failed to load checklist.' });
  }
}

async function addChecklistItem(req, res) {
  try {
    const { tripId } = req.params;
    const { item, category } = req.body;

    if (!item) return res.status(400).json({ error: 'Item text required.' });

    const newItem = await prisma.tripChecklist.create({
      data: { tripId, item, category: category || 'general' },
    });

    return res.status(201).json(newItem);
  } catch (error) {
    logger.error('addChecklistItem error:', error);
    return res.status(500).json({ error: 'Failed to add item.' });
  }
}

async function addBulkChecklistItems(req, res) {
  try {
    const { tripId } = req.params;
    const { items } = req.body; // [{ item: "Sunscreen", category: "essentials" }, ...]

    if (!items || !Array.isArray(items)) return res.status(400).json({ error: 'Items array required.' });

    const data = items.map(i => ({
      tripId,
      item: typeof i === 'string' ? i : i.item,
      category: typeof i === 'string' ? 'ai_suggested' : (i.category || 'ai_suggested'),
    }));

    await prisma.tripChecklist.createMany({ data });

    return res.status(201).json({ message: `${data.length} items added.`, count: data.length });
  } catch (error) {
    logger.error('addBulkChecklistItems error:', error);
    return res.status(500).json({ error: 'Failed to add items.' });
  }
}

async function toggleChecklistItem(req, res) {
  try {
    const { itemId } = req.params;

    const item = await prisma.tripChecklist.findUnique({ where: { id: itemId } });
    if (!item) return res.status(404).json({ error: 'Item not found.' });

    const updated = await prisma.tripChecklist.update({
      where: { id: itemId },
      data: { isChecked: !item.isChecked },
    });

    return res.json(updated);
  } catch (error) {
    logger.error('toggleChecklistItem error:', error);
    return res.status(500).json({ error: 'Failed to toggle item.' });
  }
}

async function deleteChecklistItem(req, res) {
  try {
    const { itemId } = req.params;
    await prisma.tripChecklist.delete({ where: { id: itemId } });
    return res.json({ message: 'Item deleted.' });
  } catch (error) {
    logger.error('deleteChecklistItem error:', error);
    return res.status(500).json({ error: 'Failed to delete item.' });
  }
}

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 7: BUDGET TRACKER                                          ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function getTripBudget(req, res) {
  try {
    const { tripId } = req.params;

    const trip = await prisma.trip.findUnique({
      where: { id: tripId },
      select: { totalBudget: true, travelerCount: true, aiBudgetEstimate: true },
    });

    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    // Calculate estimated spending from bookings
    const bookings = await prisma.booking.findMany({
      where: { tripId, status: { in: ['PAID', 'ACCEPTED'] } },
      select: { totalAmount: true },
    });

    // Calculate estimated entry fees from spots
    const blocks = await prisma.block.findMany({
      where: { slot: { day: { tripId } }, blockType: 'SPOT', spotId: { not: null } },
      include: { spot: { select: { entryFee: true, name: true } } },
    });

    const activitySpending = bookings.reduce((sum, b) => sum + b.totalAmount, 0);
    const entryFeeEstimate = blocks.reduce((sum, b) => sum + (b.spot?.entryFee || 0), 0) * (trip.travelerCount || 1);
    const totalEstimated = activitySpending + entryFeeEstimate;

    // Actuals: logged expenses mapped onto the 5 AI budget categories
    const expenses = await prisma.expense.findMany({
      where: { tripId },
      select: { amount: true, category: true },
    });
    const expensesByCategory = {};
    let expensesTotal = 0;
    for (const e of expenses) {
      const cat = mapExpenseCategory(e.category);
      expensesByCategory[cat] = (expensesByCategory[cat] || 0) + e.amount;
      expensesTotal += e.amount;
    }

    return res.json({
      budget: trip.totalBudget || 0,
      spent: {
        activities: activitySpending,
        entryFees: entryFeeEstimate,
        total: totalEstimated,
      },
      percentage: trip.totalBudget > 0 ? Math.round((totalEstimated / trip.totalBudget) * 100) : 0,
      perPerson: trip.travelerCount > 0 ? Math.round(totalEstimated / trip.travelerCount) : totalEstimated,
      aiEstimate: trip.aiBudgetEstimate || null,
      expensesByCategory,
      expensesTotal,
    });
  } catch (error) {
    logger.error('getTripBudget error:', error);
    return res.status(500).json({ error: 'Failed to load budget.' });
  }
}

// Map free-form expense categories onto the AI budget's 5 fixed categories
function mapExpenseCategory(raw) {
  const c = String(raw || '').toLowerCase();
  if (/hotel|stay|accommodation|hostel|lodge|homestay|room/.test(c)) return 'Accommodation';
  if (/food|meal|restaurant|cafe|snack|drink|breakfast|lunch|dinner/.test(c)) return 'Food';
  if (/transport|taxi|cab|fuel|bus|train|flight|auto|petrol|parking|toll/.test(c)) return 'Local Transport';
  if (/activity|ticket|entry|tour|adventure|experience|guide/.test(c)) return 'Activities & Entry Fees';
  return 'Shopping & Misc';
}

async function updateTripBudget(req, res) {
  try {
    const { tripId } = req.params;
    const { budget } = req.body;

    await prisma.trip.update({
      where: { id: tripId },
      data: { totalBudget: parseFloat(budget) || 0 },
    });

    return res.json({ message: 'Budget updated.', budget: parseFloat(budget) });
  } catch (error) {
    logger.error('updateTripBudget error:', error);
    return res.status(500).json({ error: 'Failed to update budget.' });
  }
}

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 8: TRIP NOTES / TRAVEL JOURNAL                             ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function getTripNotes(req, res) {
  try {
    const { tripId } = req.params;
    const userId = req.user.userId;

    const notes = await prisma.tripNote.findMany({
      where: { tripId, userId },
      orderBy: [{ dayNumber: 'asc' }, { createdAt: 'desc' }],
    });

    return res.json({ notes });
  } catch (error) {
    logger.error('getTripNotes error:', error);
    return res.status(500).json({ error: 'Failed to load notes.' });
  }
}

async function createTripNote(req, res) {
  try {
    const { tripId } = req.params;
    const userId = req.user.userId;
    const { content, mood, dayNumber } = req.body;

    if (!content) return res.status(400).json({ error: 'Content required.' });

    const note = await prisma.tripNote.create({
      data: {
        tripId,
        userId,
        content,
        mood: mood || null,
        dayNumber: dayNumber ? parseInt(dayNumber) : null,
      },
    });

    return res.status(201).json(note);
  } catch (error) {
    logger.error('createTripNote error:', error);
    return res.status(500).json({ error: 'Failed to create note.' });
  }
}

async function updateTripNote(req, res) {
  try {
    const { noteId } = req.params;
    const userId = req.user.userId;
    const { content, mood } = req.body;

    const note = await prisma.tripNote.findFirst({ where: { id: noteId, userId } });
    if (!note) return res.status(404).json({ error: 'Note not found.' });

    const updated = await prisma.tripNote.update({
      where: { id: noteId },
      data: {
        content: content !== undefined ? content : note.content,
        mood: mood !== undefined ? mood : note.mood,
      },
    });

    return res.json(updated);
  } catch (error) {
    logger.error('updateTripNote error:', error);
    return res.status(500).json({ error: 'Failed to update note.' });
  }
}

async function deleteTripNote(req, res) {
  try {
    const { noteId } = req.params;
    const userId = req.user.userId;

    const note = await prisma.tripNote.findFirst({ where: { id: noteId, userId } });
    if (!note) return res.status(404).json({ error: 'Note not found.' });

    await prisma.tripNote.delete({ where: { id: noteId } });
    return res.json({ message: 'Note deleted.' });
  } catch (error) {
    logger.error('deleteTripNote error:', error);
    return res.status(500).json({ error: 'Failed to delete note.' });
  }
}

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 9: EXPLORE / DISCOVER PAGE (PUBLIC)                        ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function exploreDestinations(req, res) {
  try {
    const { search, stateId, type, page = 1, limit = 12 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const where = { ...VTM_LIVE_CONFIG.getDemoFilter() };
    if (search) where.name = { contains: search, mode: 'insensitive' };
    if (stateId) where.stateId = stateId;
    if (type) where.type = type;

    const [destinations, total] = await Promise.all([
      prisma.destination.findMany({
        where,
        include: {
          state: { select: { name: true } },
          _count: { select: { travelSpots: { where: VTM_LIVE_CONFIG.getDemoFilter() } } },
        },
        orderBy: { priorityScore: 'desc' },
        skip,
        take: parseInt(limit),
      }),
      prisma.destination.count({ where }),
    ]);

    return res.json({
      destinations: destinations.map(d => ({
        id: d.id,
        name: d.name,
        slug: d.slug,
        type: d.type,
        description: d.description,
        heroImage: d.heroImage,
        state: d.state?.name,
        spotCount: d._count.travelSpots,
        avgDays: d.avgDays,
      })),
      total,
      page: parseInt(page),
      totalPages: Math.ceil(total / parseInt(limit)),
    });
  } catch (error) {
    logger.error('exploreDestinations error:', error);
    return res.status(500).json({ error: 'Failed to load destinations.' });
  }
}

async function explorePopularSpots(req, res) {
  try {
    const { limit = 12 } = req.query;

    const spots = await prisma.travelSpot.findMany({
      where: VTM_LIVE_CONFIG.getDemoFilter(),
      orderBy: { priorityScore: 'desc' },
      take: parseInt(limit),
      select: {
        id: true,
        name: true,
        slug: true,
        type: true,
        imageUrl: true,
        aiSummary: true,
        priorityScore: true,
        entryFee: true,
        visitDurationMinutes: true,
        destination: { select: { name: true, slug: true } },
      },
    });

    return res.json({ spots });
  } catch (error) {
    logger.error('explorePopularSpots error:', error);
    return res.status(500).json({ error: 'Failed to load spots.' });
  }
}

// ╔══════════════════════════════════════════════════════════════════════╗
// ║  FEATURE 10: LOCAL TRANSPORT & RENTALS                              ║
// ╚══════════════════════════════════════════════════════════════════════╝

async function getTripTransport(req, res) {
  try {
    const { tripId } = req.params;
    const transport = await prisma.tripTransport.findUnique({
      where: { tripId },
      include: {
        listing: {
          include: {
            vehicleModel: true,
            provider: true
          }
        }
      }
    });

    if (!transport) {
      return res.json({
        tripId,
        listingId: null,
        rentalType: null,
        rentalProvider: null,
        rentalDetails: null,
        cabProvider: null,
        cabDetails: null,
        estimatedCost: 0,
      });
    }

    return res.json(transport);
  } catch (error) {
    logger.error('getTripTransport error:', error);
    return res.status(500).json({ error: 'Failed to load transport details.' });
  }
}

async function updateTripTransport(req, res) {
  try {
    const { tripId } = req.params;
    const data = req.body;

    const transport = await prisma.tripTransport.upsert({
      where: { tripId },
      update: {
        listingId: data.listingId || null,
        rentalType: data.rentalType,
        rentalProvider: data.rentalProvider,
        rentalDetails: data.rentalDetails,
        cabProvider: data.cabProvider,
        cabDetails: data.cabDetails,
        estimatedCost: parseFloat(data.estimatedCost) || 0,
      },
      create: {
        tripId,
        listingId: data.listingId || null,
        rentalType: data.rentalType,
        rentalProvider: data.rentalProvider,
        rentalDetails: data.rentalDetails,
        cabProvider: data.cabProvider,
        cabDetails: data.cabDetails,
        estimatedCost: parseFloat(data.estimatedCost) || 0,
      },
    });

    return res.json(transport);
  } catch (error) {
    logger.error('updateTripTransport error:', error);
    return res.status(500).json({ error: 'Failed to update transport details.' });
  }
}

async function getTransportMarketplace(req, res) {
  try {
    const { city, type } = req.query;

    const vehicles = await prisma.vehicleModel.findMany({
      where: type ? { type } : {},
      include: {
        listings: {
          where: { status: 'AVAILABLE' },
          include: { provider: true },
          orderBy: { pricePerDay: 'asc' },
        }
      }
    });

    // Transform for aggregation
    const marketplace = vehicles.map(v => ({
      id: v.id,
      name: v.name,
      type: v.type,
      imageUrl: v.imageUrl,
      description: v.description,
      listings: v.listings.map(l => ({
        id: l.id,
        price: l.pricePerDay,
        provider: {
          id: l.provider.id,
          name: l.provider.name,
          phone: l.provider.phone,
          rating: l.provider.rating,
          city: l.provider.city
        }
      })),
      startingPrice: v.listings.length > 0 ? v.listings[0].pricePerDay : null,
      vendorCount: v.listings.length
    }));

    return res.json({ marketplace });
  } catch (error) {
    logger.error('getTransportMarketplace error:', error);
    return res.status(500).json({ error: 'Failed to load marketplace.' });
  }
}

module.exports = {
  // Feature 1: Dashboard Stats
  getDashboardStats,
  // Feature 2: Spot Visited
  toggleSpotVisit,
  getTripProgress,
  // Feature 3: Share
  createShareLink,
  getSharedTrip,
  // Feature 4: Forgot Password
  forgotPassword,
  resetPassword,
  // Feature 5: Weather
  getRealWeather,
  // Feature 6: Checklist
  getChecklist,
  addChecklistItem,
  addBulkChecklistItems,
  toggleChecklistItem,
  deleteChecklistItem,
  // Feature 7: Budget
  getTripBudget,
  updateTripBudget,
  // Feature 8: Notes
  getTripNotes,
  createTripNote,
  updateTripNote,
  deleteTripNote,
  // Feature 9: Explore
  exploreDestinations,
  explorePopularSpots,
  // Feature 10: Transport
  getTripTransport,
  updateTripTransport,
  getTransportMarketplace,
};
