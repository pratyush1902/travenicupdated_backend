const prisma = require('../config/database');
const logger = require('../utils/logger');
const { syncExpiredTrips } = require('../utils/tripLifecycle');
const {
  createDestinationSchema,
  createTravelSpotSchema,
  createActivitySchema,
} = require('../utils/validators');

// GET /admin/destinations
async function getDestinations(req, res, next) {
  try {
    const dests = await prisma.destination.findMany({
      orderBy: { name: 'asc' }
    });
    res.json(dests);
  } catch (error) { next(error); }
}

// POST /admin/destinations
async function createDestination(req, res) {
  try {
    const parsed = createDestinationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed.', details: parsed.error.flatten().fieldErrors });
    }

    // Verify state exists
    const state = await prisma.state.findUnique({ where: { id: parsed.data.stateId } });
    if (!state) {
      return res.status(404).json({ error: 'State not found.' });
    }

    const destination = await prisma.destination.create({ data: parsed.data });

    logger.info(`Admin created destination: ${destination.name}`);
    return res.status(201).json({ message: 'Destination created.', destination });
  } catch (error) {
    if (error.code === 'P2002') {
      return res.status(409).json({ error: 'A destination with this name already exists in the given state.' });
    }
    logger.error('createDestination error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /admin/travel-spots
async function createTravelSpot(req, res) {
  try {
    const parsed = createTravelSpotSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed.', details: parsed.error.flatten().fieldErrors });
    }

    // Verify destination exists
    const destination = await prisma.destination.findUnique({ where: { id: parsed.data.destinationId } });
    if (!destination) {
      return res.status(404).json({ error: 'Destination not found.' });
    }

    // Verify zone if provided
    if (parsed.data.zoneId) {
      const zone = await prisma.zone.findUnique({ where: { id: parsed.data.zoneId } });
      if (!zone) {
        return res.status(404).json({ error: 'Zone not found.' });
      }
    }

    const { closedDays, tags, suitableFor, galleryUrls, ...rest } = parsed.data;

    const spot = await prisma.travelSpot.create({
      data: {
        ...rest,
        closedDays: closedDays || [],
        tags: tags || [],
        suitableFor: suitableFor || [],
        galleryUrls: galleryUrls || [],
      }
    });

    logger.info(`Admin created travel spot: ${spot.name}`);
    return res.status(201).json({ message: 'Travel spot created.', spot });
  } catch (error) {
    if (error.code === 'P2002') {
      return res.status(409).json({ error: 'A travel spot with this slug already exists.' });
    }
    logger.error('createTravelSpot error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /admin/zones/:destinationId
async function getZones(req, res) {
  try {
    const { destinationId } = req.params;
    const zones = await prisma.zone.findMany({
      where: { destinationId },
      orderBy: { name: 'asc' }
    });
    return res.status(200).json({ zones });
  } catch (error) {
    logger.error('getZones error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /admin/activities
async function createActivity(req, res) {
  try {
    const parsed = createActivitySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed.', details: parsed.error.flatten().fieldErrors });
    }

    // Verify travel spot exists
    const spot = await prisma.travelSpot.findUnique({ where: { id: parsed.data.travelSpotId } });
    if (!spot) {
      return res.status(404).json({ error: 'Travel spot not found.' });
    }

    const activity = await prisma.activity.create({ data: parsed.data });

    logger.info(`Admin created activity: ${activity.name}`);
    return res.status(201).json({ message: 'Activity created.', activity });
  } catch (error) {
    logger.error('createActivity error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /admin/users
async function getAdminUsers(req, res) {
  try {
    const users = await prisma.user.findMany({
      select: {
        id: true,
        fullName: true,
        email: true,
        role: true,
        plan: true,
        extraItinerarySlots: true,
        aiGenerationsCount: true,
        createdAt: true,
        isVerified: true,
        _count: {
          select: { trips: true }
        }
      },
      orderBy: { createdAt: 'desc' },
    });

    const formattedUsers = users.map(u => ({
      ...u,
      activeTripCount: u._count.trips,
      _count: undefined
    }));

    return res.status(200).json({ count: formattedUsers.length, users: formattedUsers });
  } catch (error) {
    logger.error('getAdminUsers error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /admin/payments
async function getAdminPayments(req, res) {
  try {
    const payments = await prisma.payment.findMany({
      include: {
        user: {
          select: {
            fullName: true,
            email: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return res.status(200).json({ count: payments.length, payments });
  } catch (error) {
    logger.error('getAdminPayments error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// PATCH /admin/destinations/:id
async function updateDestination(req, res) {
  try {
    const { id } = req.params;
    // Whitelist fields (admin form sends imageUrl — map to heroImage)
    const { name, description, stateId, type, avgDays, priorityScore, budgetInfo, checklistInfo, hubInfo } = req.body;
    const heroImage = req.body.heroImage ?? req.body.imageUrl;
    const data = Object.fromEntries(
      Object.entries({ name, description, stateId, type, avgDays, priorityScore, budgetInfo, checklistInfo, hubInfo, heroImage })
        .filter(([, v]) => v !== undefined)
    );
    const destination = await prisma.destination.update({
      where: { id },
      data,
    });
    return res.status(200).json({ message: 'Destination updated.', destination });
  } catch (error) {
    logger.error('updateDestination error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// DELETE /admin/destinations/:id
async function deleteDestination(req, res) {
  try {
    const { id } = req.params;
    await prisma.destination.delete({ where: { id } });
    return res.status(200).json({ message: 'Destination deleted.' });
  } catch (error) {
    logger.error('deleteDestination error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// PATCH /admin/travel-spots/:id
async function updateTravelSpot(req, res) {
  try {
    const { id } = req.params;
    const spot = await prisma.travelSpot.update({
      where: { id },
      data: req.body,
    });
    return res.status(200).json({ message: 'Travel spot updated.', spot });
  } catch (error) {
    logger.error('updateTravelSpot error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// DELETE /admin/travel-spots/:id
async function deleteTravelSpot(req, res) {
  try {
    const { id } = req.params;
    await prisma.travelSpot.delete({ where: { id } });
    return res.status(200).json({ message: 'Travel spot deleted.' });
  } catch (error) {
    logger.error('deleteTravelSpot error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// PATCH /admin/activities/:id
async function updateActivity(req, res) {
  try {
    const { id } = req.params;
    const activity = await prisma.activity.update({
      where: { id },
      data: req.body,
    });
    return res.status(200).json({ message: 'Activity updated.', activity });
  } catch (error) {
    logger.error('updateActivity error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// DELETE /admin/activities/:id
async function deleteActivity(req, res) {
  try {
    const { id } = req.params;
    await prisma.activity.delete({ where: { id } });
    return res.status(200).json({ message: 'Activity deleted.' });
  } catch (error) {
    logger.error('deleteActivity error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// PATCH /admin/users/:id
async function updateUser(req, res) {
  try {
    const { id } = req.params;
    const { role, plan, extraItinerarySlots } = req.body;
    const user = await prisma.user.update({
      where: { id },
      data: { role, plan, extraItinerarySlots },
      select: { id: true, fullName: true, email: true, role: true, plan: true, extraItinerarySlots: true }
    });
    return res.status(200).json({ message: 'User updated.', user });
  } catch (error) {
    logger.error('updateUser error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /admin/travel-spots
async function getAdminTravelSpots(req, res) {
  try {
    const spots = await prisma.travelSpot.findMany({
      include: { destination: { select: { name: true } }, _count: { select: { activities: true } } },
      orderBy: { createdAt: 'desc' }
    });
    return res.status(200).json({ spots });
  } catch (error) {
    logger.error('getAdminTravelSpots error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /admin/activities
async function getAdminActivities(req, res) {
  try {
    const activities = await prisma.activity.findMany({
      include: { travelSpot: { select: { name: true } } },
      orderBy: { createdAt: 'desc' }
    });
    return res.status(200).json({ activities });
  } catch (error) {
    logger.error('getAdminActivities error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /admin/trips
async function getAdminTrips(req, res) {
  try {
    await syncExpiredTrips();

    const trips = await prisma.trip.findMany({
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            email: true
          }
        },
        destination: {
          select: {
            name: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return res.status(200).json({ count: trips.length, trips });
  } catch (error) {
    logger.error('getAdminTrips error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// PATCH /admin/update-credentials
async function updateAdminCredentials(req, res) {
  try {
    const { email, password } = req.body;
    const adminId = req.user.userId;

    const updateData = {};
    if (email) updateData.email = email;
    if (password) {
      const bcrypt = require('bcrypt');
      updateData.passwordHash = await bcrypt.hash(password, 12);
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ error: 'At least one field (email or password) must be provided.' });
    }

    const admin = await prisma.user.update({
      where: { id: adminId },
      data: updateData,
      select: { id: true, email: true, role: true }
    });

    logger.info(`Admin ${admin.email} updated their credentials.`);
    return res.status(200).json({ message: 'Credentials updated successfully.', admin });
  } catch (error) {
    if (error.code === 'P2002') {
      return res.status(409).json({ error: 'This email is already in use.' });
    }
    logger.error('updateAdminCredentials error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}


const travelerDnaService = require('../services/travelerDna.service');

const getUserDNA = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { recalculate } = req.query;

    if (recalculate === 'true') {
      const submission = await prisma.dNAQuizSubmission.findFirst({
        where: { userId: id },
        orderBy: { createdAt: 'desc' }
      });
      if (!submission) {
        return res.status(404).json({ message: 'No quiz submissions found.' });
      }
      const newProfile = await travelerDnaService.calculateProfile(id, submission.quizVersionId, submission.answers);
      return res.json({ dna: newProfile });
    }

    const profile = await prisma.travelerDNAProfile.findFirst({
      where: { userId: id, isCurrent: true }
    });

    if (!profile) {
      return res.status(404).json({ message: 'No Traveler DNA found for this user.' });
    }

    res.json({ dna: profile });
  } catch (error) {
    next(error);
  }
};

const recalculateUserDNA = async (req, res, next) => {
  try {
    const { id } = req.params;
    const submission = await prisma.dNAQuizSubmission.findFirst({
      where: { userId: id },
      orderBy: { createdAt: 'desc' }
    });

    if (!submission) {
      return res.status(404).json({ message: 'No quiz submissions found for this user.' });
    }

    const newProfile = await travelerDnaService.calculateProfile(id, submission.quizVersionId, submission.answers);
    res.json({ dna: newProfile });
  } catch (error) {
    next(error);
  }
};


const getExclusiveListings = async (req, res, next) => {
  try {
    const listings = await prisma.exclusiveListing.findMany({
      include: { destinations: { select: { name: true } } },
      orderBy: { displayOrder: 'asc' }
    });
    const mapped = listings.map(l => ({ ...l, destination: l.destinations }));
    res.json(mapped);
  } catch (error) { next(error); }
};

const { extractWeeklyHoursFromInput, isValidCoordPair } = require('../utils/placesCsv');

function sanitizeExclusivePayload(body = {}) {
  const data = { ...body };
  delete data.destination;
  delete data.destinations;

  if (body.latitude !== undefined || body.longitude !== undefined) {
    const rawLat = body.latitude === '' || body.latitude === null ? null : Number.parseFloat(body.latitude);
    const rawLng = body.longitude === '' || body.longitude === null ? null : Number.parseFloat(body.longitude);
    if ((rawLat === null) !== (rawLng === null)) {
      return { error: 'Both latitude and longitude must be provided together (or both cleared).' };
    }
    if (rawLat !== null && !isValidCoordPair(rawLat, rawLng)) {
      return { error: 'Invalid or (0,0) coordinates on exclusive listing.' };
    }
    data.latitude = rawLat;
    data.longitude = rawLng;
  }

  if (body.openingHours !== undefined || ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].some((d) => body[d] !== undefined)) {
    const hoursRes = extractWeeklyHoursFromInput(body);
    if (hoursRes.error) return { error: hoursRes.error };
    data.openingHours = hoursRes.openingHours;
  }
  for (const d of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
    delete data[d];
  }

  if (body.open24Hours !== undefined) {
    data.open24Hours = Boolean(body.open24Hours);
  }
  if (body.markVerifiedNow) {
    data.verifiedAt = new Date();
  } else if (body.verifiedAt !== undefined) {
    if (!body.verifiedAt) {
      data.verifiedAt = null;
    } else {
      const d = new Date(body.verifiedAt);
      if (Number.isNaN(d.getTime())) return { error: 'Invalid verifiedAt date.' };
      data.verifiedAt = d;
    }
  }
  delete data.markVerifiedNow;
  data.updatedAt = new Date();
  return { data };
}

const verifyExclusiveListing = async (req, res, next) => {
  try {
    const { id } = req.params;
    const listing = await prisma.exclusiveListing.update({
      where: { id },
      data: { verifiedAt: new Date(), updatedAt: new Date() },
    });
    res.json(listing);
  } catch (error) { next(error); }
};

const createExclusiveListing = async (req, res, next) => {
  try {
    const parsed = sanitizeExclusivePayload(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const data = parsed.data;
    if (!data.id) data.id = require('crypto').randomUUID();
    const listing = await prisma.exclusiveListing.create({ data });
    res.status(201).json(listing);
  } catch (error) { next(error); }
};

const updateExclusiveListing = async (req, res, next) => {
  try {
    const { id } = req.params;
    const parsed = sanitizeExclusivePayload(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const data = parsed.data;
    delete data.id; // Prevent updating the ID field
    const listing = await prisma.exclusiveListing.update({ where: { id }, data });
    res.json(listing);
  } catch (error) { next(error); }
};

const deleteExclusiveListing = async (req, res, next) => {
  try {
    const { id } = req.params;
    await prisma.exclusiveListing.delete({ where: { id } });
    res.json({ message: 'Deleted' });
  } catch (error) { next(error); }
};

// ─── AI Telemetry ────────────────────────────────────────────────────

async function getAILogs(req, res) {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 200, 1000);
    const logs = await prisma.aIGenerationLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return res.status(200).json({ count: logs.length, logs });
  } catch (error) {
    logger.error('getAILogs error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(sortedValues.length - 1, Math.ceil((p / 100) * sortedValues.length) - 1);
  return sortedValues[Math.max(0, idx)];
}

async function getAIMetrics(req, res) {
  try {
    const days = Math.min(parseInt(req.query.days) || 7, 90);
    const since = new Date(Date.now() - days * 86400000);

    const logs = await prisma.aIGenerationLog.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: 'asc' },
    });

    const total = logs.length;
    const failures = logs.filter(l => !l.success);
    const latencies = logs.filter(l => l.success && l.latencyMs > 0).map(l => l.latencyMs).sort((a, b) => a - b);

    // Daily time series
    const dailyMap = {};
    for (const log of logs) {
      const date = log.createdAt.toISOString().slice(0, 10);
      if (!dailyMap[date]) dailyMap[date] = { date, total: 0, failures: 0, cacheHits: 0, tokens: 0 };
      dailyMap[date].total += 1;
      if (!log.success) dailyMap[date].failures += 1;
      if (log.cacheHit) dailyMap[date].cacheHits += 1;
      dailyMap[date].tokens += (log.promptTokens || 0) + (log.outputTokens || 0);
    }

    // Per-model breakdown
    const modelMap = {};
    for (const log of logs) {
      if (!modelMap[log.model]) modelMap[log.model] = { model: log.model, total: 0, failures: 0, avgLatencyMs: 0 };
      modelMap[log.model].total += 1;
      if (!log.success) modelMap[log.model].failures += 1;
      modelMap[log.model].avgLatencyMs += log.latencyMs || 0;
    }
    for (const m of Object.values(modelMap)) {
      m.avgLatencyMs = m.total > 0 ? Math.round(m.avgLatencyMs / m.total) : 0;
    }

    return res.status(200).json({
      periodDays: days,
      summary: {
        total,
        successRate: total > 0 ? Math.round(((total - failures.length) / total) * 1000) / 10 : 100,
        cacheHitRate: total > 0 ? Math.round((logs.filter(l => l.cacheHit).length / total) * 1000) / 10 : 0,
        fallbackRate: total > 0 ? Math.round((logs.filter(l => l.fallbackUsed).length / total) * 1000) / 10 : 0,
        avgLatencyMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0,
        p95LatencyMs: percentile(latencies, 95),
        totalPromptTokens: logs.reduce((s, l) => s + (l.promptTokens || 0), 0),
        totalOutputTokens: logs.reduce((s, l) => s + (l.outputTokens || 0), 0),
      },
      daily: Object.values(dailyMap),
      byModel: Object.values(modelMap),
      recentFailures: failures.slice(-10).reverse().map(f => ({
        id: f.id,
        model: f.model,
        errorMessage: f.errorMessage,
        createdAt: f.createdAt,
      })),
    });
  } catch (error) {
    logger.error('getAIMetrics error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = {
  getDestinations,
  getExclusiveListings,
  createExclusiveListing,
  updateExclusiveListing,
  verifyExclusiveListing,
  deleteExclusiveListing,
  getUserDNA,
  recalculateUserDNA,
  createDestination,
  updateDestination,
  deleteDestination,
  createTravelSpot,
  updateTravelSpot,
  deleteTravelSpot,
  createActivity,
  updateActivity,
  deleteActivity,
  getAdminUsers,
  updateUser,
  getAdminTravelSpots,
  getAdminActivities,
  getAdminTrips,
  getAdminPayments,
  getZones,
  updateAdminCredentials,
  getAILogs,
  getAIMetrics
};
