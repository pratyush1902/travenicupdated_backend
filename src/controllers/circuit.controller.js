const prisma = require('../config/database');
const logger = require('../utils/logger');

// GET /api/circuits - List active circuits, optionally filtered by state or destinationId
const getCircuits = async (req, res) => {
  try {
    const { destinationId, state } = req.query;

    const where = {
      status: 'active'
    };

    if (state) {
      where.destinationState = {
        equals: state,
        mode: 'insensitive'
      };
    }

    if (destinationId) {
      where.stops = {
        some: {
          destinationId: destinationId
        }
      };
    }

    const circuits = await prisma.circuit.findMany({
      where,
      include: {
        stops: {
          orderBy: {
            stopOrder: 'asc'
          },
          include: {
            destination: {
              select: {
                id: true,
                name: true,
                slug: true,
                heroImage: true,
                description: true,
                type: true,
                avgDays: true
              }
            }
          }
        },
        seasonalInfos: true
      },
      orderBy: {
        backpackerScore: 'desc'
      }
    });

    res.status(200).json({
      success: true,
      count: circuits.length,
      data: circuits
    });
  } catch (error) {
    logger.error('Error fetching circuits:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch circuits',
      error: error.message
    });
  }
};

// GET /api/circuits/:idOrSlug - Get a single circuit by ID or slug
const getCircuitById = async (req, res) => {
  try {
    const { id } = req.params;

    // Check if the param is a UUID or slug
    const isUuid = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id);

    const circuit = await prisma.circuit.findFirst({
      where: isUuid ? { id } : { slug: id },
      include: {
        stops: {
          orderBy: {
            stopOrder: 'asc'
          },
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
                recommendedStayDuration: true
              }
            }
          }
        },
        seasonalInfos: true
      }
    });

    if (!circuit) {
      return res.status(404).json({
        success: false,
        message: 'Circuit not found'
      });
    }

    res.status(200).json({
      success: true,
      data: circuit
    });
  } catch (error) {
    logger.error('Error fetching circuit details:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch circuit details',
      error: error.message
    });
  }
};

module.exports = {
  getCircuits,
  getCircuitById
};
