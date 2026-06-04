const prisma = require('../config/database');
const logger = require('../utils/logger');
const {
  createDestinationSchema,
  createTravelSpotSchema,
  createActivitySchema,
} = require('../utils/validators');

const { recalculateTravelerDNA } = require('../services/dna.service');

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
    const destination = await prisma.destination.update({
      where: { id },
      data: req.body,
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

// GET /admin/ai-logs
async function getAdminAILogs(req, res) {
  try {
    const logs = await prisma.aIGenerationLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    return res.status(200).json({ count: logs.length, logs });
  } catch (error) {
    logger.error('getAdminAILogs error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// GET /admin/users/:id/dna
async function getUserDNA(req, res) {
  try {
    const { id } = req.params;
    const { recalculate } = req.query;

    const user = await prisma.user.findUnique({
      where: { id },
      select: { dna: true }
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    // Check if DNA has already been calculated and contains data.
    // If not, or if recalculation is explicitly requested, generate it.
    let dnaData = user.dna;
    if (!dnaData || Object.keys(dnaData).length === 0 || recalculate === 'true') {
      dnaData = await recalculateTravelerDNA(id);
    }

    return res.status(200).json({ dna: dnaData });
  } catch (error) {
    logger.error('getUserDNA error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// POST /admin/users/:id/dna/recalculate
async function recalculateUserDNA(req, res) {
  try {
    const { id } = req.params;
    const dnaData = await recalculateTravelerDNA(id);
    return res.status(200).json({ message: 'DNA recalculated successfully.', dna: dnaData });
  } catch (error) {
    logger.error('recalculateUserDNA error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = { 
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
  getAdminAILogs,
  getUserDNA,
  recalculateUserDNA
};

