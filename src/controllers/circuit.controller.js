const prisma = require('../config/database');
const logger = require('../utils/logger');

const CIRCUIT_INCLUDE = {
  stops: {
    orderBy: { stopOrder: 'asc' },
    include: {
      destination: {
        select: {
          id: true,
          name: true,
          slug: true,
          heroImage: true,
          description: true,
          type: true,
          avgDays: true,
        },
      },
    },
  },
  seasonalInfos: {
    orderBy: { createdAt: 'asc' },
  },
};

function normalizeStringArray(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(',').map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '');
}

function formatCircuit(circuit) {
  if (!circuit) return null;
  return {
    ...circuit,
    tags: normalizeStringArray(circuit.tags),
    backpackerScore: typeof circuit.backpackerScore === 'number' ? circuit.backpackerScore : 5.0,
    stops: (circuit.stops || []).map((stop) => ({
      ...stop,
      transportOptions: normalizeStringArray(stop.transportOptions),
      recommendedActivities: normalizeStringArray(stop.recommendedActivities),
    })),
    seasonalInfos: (circuit.seasonalInfos || []).map((info) => ({
      ...info,
      tips: normalizeStringArray(info.tips),
    })),
  };
}

function mapStopsPayload(stops) {
  if (!Array.isArray(stops)) return [];
  return [...stops]
    .sort((a, b) => (Number(a?.stopOrder) || 0) - (Number(b?.stopOrder) || 0))
    .map((stop, index) => ({
      stopOrder: index + 1,
      destinationId: stop.destinationId,
      averageStayTime: stop.averageStayTime ? String(stop.averageStayTime).trim() : '1 day',
      travelTimeToNextStop: Number.isFinite(Number(stop.travelTimeToNextStop))
        ? Math.max(0, parseInt(stop.travelTimeToNextStop, 10))
        : 0,
      transportOptions: normalizeStringArray(stop.transportOptions),
      weatherSensitivity: stop.weatherSensitivity ? String(stop.weatherSensitivity).trim() : null,
      recommendedActivities: normalizeStringArray(stop.recommendedActivities),
    }));
}

function mapSeasonalPayload(seasonalInfos) {
  if (!Array.isArray(seasonalInfos)) return [];
  return seasonalInfos
    .filter((info) => info && info.season)
    .map((info) => ({
      season: String(info.season).trim().toLowerCase(),
      status: info.status ? String(info.status).trim().toLowerCase() : 'ideal',
      warningNote: info.warningNote ? String(info.warningNote).trim() : null,
      tips: normalizeStringArray(info.tips),
    }));
}

function buildCircuitFields(body, { isCreate }) {
  const data = {};

  if (body.circuitName !== undefined) {
    data.circuitName = String(body.circuitName).trim();
  }
  if (body.slug !== undefined || (isCreate && body.circuitName !== undefined)) {
    const rawSlug = body.slug !== undefined && String(body.slug).trim() !== ''
      ? body.slug
      : body.circuitName;
    data.slug = slugify(rawSlug);
  }
  if (body.description !== undefined) {
    data.description = body.description ? String(body.description).trim() : null;
  }
  if (body.destinationState !== undefined) {
    data.destinationState = String(body.destinationState).trim();
  }
  if (body.region !== undefined) {
    data.region = body.region ? String(body.region).trim() : null;
  }
  if (body.tags !== undefined || isCreate) {
    data.tags = normalizeStringArray(body.tags);
  }
  if (body.difficultyLevel !== undefined) {
    data.difficultyLevel = String(body.difficultyLevel).trim().toLowerCase() || 'moderate';
  }
  if (body.estimatedBudget !== undefined) {
    data.estimatedBudget =
      body.estimatedBudget !== null && body.estimatedBudget !== '' && Number.isFinite(Number(body.estimatedBudget))
        ? Number(body.estimatedBudget)
        : null;
  }
  if (body.recommendedDuration !== undefined) {
    const dur = parseInt(body.recommendedDuration, 10);
    data.recommendedDuration = Number.isFinite(dur) && dur > 0 ? dur : 3;
  }
  if (body.bestSeason !== undefined) {
    data.bestSeason = body.bestSeason ? String(body.bestSeason).trim() : null;
  }
  if (body.backpackerScore !== undefined) {
    const score = Number(body.backpackerScore);
    data.backpackerScore = Number.isFinite(score) ? score : 5.0;
  }
  if (body.coverImage !== undefined) {
    data.coverImage = body.coverImage ? String(body.coverImage).trim() : null;
  }
  if (body.status !== undefined) {
    data.status = String(body.status).trim().toLowerCase() || 'active';
  }
  if (body.isFeatured !== undefined) {
    data.isFeatured = Boolean(body.isFeatured);
  }
  if (body.isTrending !== undefined) {
    data.isTrending = Boolean(body.isTrending);
  }

  return data;
}

function handleCircuitError(res, error, context) {
  if (error?.code === 'P2002') {
    const msg = 'A circuit with this slug already exists.';
    return res.status(409).json({ error: msg, message: msg });
  }
  if (error?.code === 'P2003') {
    const msg = 'One or more selected destinations do not exist.';
    return res.status(400).json({ error: msg, message: msg });
  }
  if (error?.code === 'P2025') {
    const msg = 'Circuit not found.';
    return res.status(404).json({ error: msg, message: msg });
  }
  logger.error(`${context} error:`, error);
  return res.status(500).json({ error: 'Internal server error.', message: 'Internal server error.' });
}

// GET /api/circuits (Public)
async function getCircuits(req, res) {
  try {
    const { destinationId, state } = req.query;
    const where = { status: 'active' };
    const andClauses = [];

    if (state && String(state).trim()) {
      const stateName = String(state).trim();
      andClauses.push({
        OR: [
          { destinationState: { equals: stateName, mode: 'insensitive' } },
          {
            stops: {
              some: {
                destination: {
                  state: { name: { equals: stateName, mode: 'insensitive' } },
                },
              },
            },
          },
        ],
      });
    }

    if (destinationId && String(destinationId).trim()) {
      andClauses.push({
        stops: { some: { destinationId: String(destinationId).trim() } },
      });
    }

    if (andClauses.length > 0) {
      where.AND = andClauses;
    }

    const circuits = await prisma.circuit.findMany({
      where,
      include: CIRCUIT_INCLUDE,
      orderBy: [{ isFeatured: 'desc' }, { backpackerScore: 'desc' }, { createdAt: 'desc' }],
    });

    const data = circuits.map(formatCircuit);
    return res.status(200).json({ count: data.length, data });
  } catch (error) {
    return handleCircuitError(res, error, 'getCircuits');
  }
}

// GET /api/circuits/:id (Public + Admin edit page)
async function getCircuitById(req, res) {
  try {
    const { id } = req.params;
    const circuit = await prisma.circuit.findFirst({
      where: { OR: [{ id }, { slug: id }] },
      include: CIRCUIT_INCLUDE,
    });

    if (!circuit) {
      return res.status(404).json({ error: 'Circuit not found.', message: 'Circuit not found.' });
    }

    return res.status(200).json({ data: formatCircuit(circuit) });
  } catch (error) {
    return handleCircuitError(res, error, 'getCircuitById');
  }
}

// GET /api/admin/circuits
async function getAdminCircuits(req, res) {
  try {
    const circuits = await prisma.circuit.findMany({
      include: CIRCUIT_INCLUDE,
      orderBy: [{ updatedAt: 'desc' }],
    });

    const data = circuits.map(formatCircuit);
    return res.status(200).json({ count: data.length, data });
  } catch (error) {
    return handleCircuitError(res, error, 'getAdminCircuits');
  }
}

// POST /api/admin/circuits
async function createCircuit(req, res) {
  try {
    const { circuitName, destinationState, stops, seasonalInfos } = req.body;
    if (!circuitName || !String(circuitName).trim() || !destinationState || !String(destinationState).trim()) {
      const msg = 'Circuit name and origin state are required.';
      return res.status(400).json({ error: msg, message: msg });
    }

    const data = buildCircuitFields(req.body, { isCreate: true });
    if (!data.slug) {
      const msg = 'A valid circuit slug is required.';
      return res.status(400).json({ error: msg, message: msg });
    }

    const mappedStops = mapStopsPayload(stops);
    const mappedSeasonal = mapSeasonalPayload(seasonalInfos);

    if (mappedStops.some((s) => !s.destinationId)) {
      const msg = 'Each circuit stop must specify a valid destinationId.';
      return res.status(400).json({ error: msg, message: msg });
    }

    const circuit = await prisma.circuit.create({
      data: {
        ...data,
        ...(mappedStops.length > 0 ? { stops: { create: mappedStops } } : {}),
        ...(mappedSeasonal.length > 0 ? { seasonalInfos: { create: mappedSeasonal } } : {}),
      },
      include: CIRCUIT_INCLUDE,
    });

    logger.info(`Admin created circuit: ${circuit.circuitName} (${circuit.id})`);
    return res.status(201).json({ message: 'Circuit created successfully.', data: formatCircuit(circuit) });
  } catch (error) {
    return handleCircuitError(res, error, 'createCircuit');
  }
}

// PATCH /api/admin/circuits/:id
async function updateCircuit(req, res) {
  try {
    const { id } = req.params;
    const existing = await prisma.circuit.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Circuit not found.', message: 'Circuit not found.' });
    }

    const data = buildCircuitFields(req.body, { isCreate: false });
    if (data.slug !== undefined && !data.slug) {
      const msg = 'Circuit slug cannot be empty.';
      return res.status(400).json({ error: msg, message: msg });
    }

    const hasStops = Array.isArray(req.body.stops);
    const hasSeasonal = Array.isArray(req.body.seasonalInfos);
    const mappedStops = hasStops ? mapStopsPayload(req.body.stops) : [];
    const mappedSeasonal = hasSeasonal ? mapSeasonalPayload(req.body.seasonalInfos) : [];

    if (hasStops && mappedStops.some((s) => !s.destinationId)) {
      const msg = 'Each circuit stop must specify a valid destinationId.';
      return res.status(400).json({ error: msg, message: msg });
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (hasStops) {
        await tx.circuitStop.deleteMany({ where: { circuitId: id } });
      }
      if (hasSeasonal) {
        await tx.seasonalInfo.deleteMany({ where: { circuitId: id } });
      }

      return tx.circuit.update({
        where: { id },
        data: {
          ...data,
          ...(hasStops && mappedStops.length > 0 ? { stops: { create: mappedStops } } : {}),
          ...(hasSeasonal && mappedSeasonal.length > 0 ? { seasonalInfos: { create: mappedSeasonal } } : {}),
        },
        include: CIRCUIT_INCLUDE,
      });
    });

    logger.info(`Admin updated circuit: ${updated.circuitName} (${updated.id})`);
    return res.status(200).json({ message: 'Circuit updated successfully.', data: formatCircuit(updated) });
  } catch (error) {
    return handleCircuitError(res, error, 'updateCircuit');
  }
}

// DELETE /api/admin/circuits/:id
async function deleteCircuit(req, res) {
  try {
    const { id } = req.params;
    await prisma.circuit.delete({ where: { id } });
    logger.info(`Admin deleted circuit: ${id}`);
    return res.status(200).json({ message: 'Circuit deleted successfully.' });
  } catch (error) {
    return handleCircuitError(res, error, 'deleteCircuit');
  }
}

// POST /api/admin/circuits/:id/duplicate
async function duplicateCircuit(req, res) {
  try {
    const { id } = req.params;
    const existing = await prisma.circuit.findUnique({
      where: { id },
      include: {
        stops: { orderBy: { stopOrder: 'asc' } },
        seasonalInfos: true,
      },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Circuit not found.', message: 'Circuit not found.' });
    }

    const uniqueSuffix = Date.now().toString(36);
    const duplicated = await prisma.circuit.create({
      data: {
        circuitName: `${existing.circuitName} (Copy)`,
        slug: `${existing.slug}-copy-${uniqueSuffix}`,
        description: existing.description,
        destinationState: existing.destinationState,
        region: existing.region,
        tags: normalizeStringArray(existing.tags),
        difficultyLevel: existing.difficultyLevel,
        estimatedBudget: existing.estimatedBudget,
        recommendedDuration: existing.recommendedDuration,
        bestSeason: existing.bestSeason,
        backpackerScore: existing.backpackerScore,
        coverImage: existing.coverImage,
        status: 'inactive',
        isFeatured: false,
        isTrending: false,
        ...(existing.stops.length > 0
          ? {
              stops: {
                create: mapStopsPayload(existing.stops),
              },
            }
          : {}),
        ...(existing.seasonalInfos.length > 0
          ? {
              seasonalInfos: {
                create: mapSeasonalPayload(existing.seasonalInfos),
              },
            }
          : {}),
      },
      include: CIRCUIT_INCLUDE,
    });

    logger.info(`Admin duplicated circuit ${id} -> ${duplicated.id}`);
    return res.status(201).json({ message: 'Circuit duplicated successfully.', data: formatCircuit(duplicated) });
  } catch (error) {
    return handleCircuitError(res, error, 'duplicateCircuit');
  }
}

module.exports = {
  getCircuits,
  getCircuitById,
  getAdminCircuits,
  createCircuit,
  updateCircuit,
  deleteCircuit,
  duplicateCircuit,
};
