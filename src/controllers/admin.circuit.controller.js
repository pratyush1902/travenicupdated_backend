const prisma = require('../config/database');
const logger = require('../utils/logger');
const { v4: uuidv4 } = require('uuid');

// GET /admin/circuits - List all circuits (active and inactive) for admin panel
const getAdminCircuits = async (req, res) => {
  try {
    const circuits = await prisma.circuit.findMany({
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
                slug: true
              }
            }
          }
        },
        seasonalInfos: true
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    res.status(200).json({
      success: true,
      count: circuits.length,
      data: circuits
    });
  } catch (error) {
    logger.error('Error fetching admin circuits:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch circuits',
      error: error.message
    });
  }
};

// POST /admin/circuits - Create a new circuit with nested stops and seasonal info
const createCircuit = async (req, res) => {
  try {
    const {
      circuitName,
      slug,
      description,
      destinationState,
      tags,
      difficultyLevel,
      estimatedBudget,
      recommendedDuration,
      bestSeason,
      backpackerScore,
      coverImage,
      status,
      isFeatured,
      isTrending,
      region,
      stops,
      seasonalInfos
    } = req.body;

    if (!circuitName || !slug || !destinationState) {
      return res.status(400).json({
        success: false,
        message: 'circuitName, slug, and destinationState are required.'
      });
    }

    // Atomic transaction to ensure schema consistency
    const result = await prisma.$transaction(async (tx) => {
      // 1. Create the circuit
      const circuit = await tx.circuit.create({
        data: {
          circuitName,
          slug,
          description,
          destinationState,
          tags: tags || [],
          difficultyLevel: difficultyLevel || 'moderate',
          estimatedBudget: estimatedBudget ? parseFloat(estimatedBudget) : null,
          recommendedDuration: recommendedDuration ? parseInt(recommendedDuration) : 3,
          bestSeason,
          backpackerScore: backpackerScore ? parseFloat(backpackerScore) : 5.0,
          coverImage,
          status: status || 'active',
          isFeatured: !!isFeatured,
          isTrending: !!isTrending,
          region
        }
      });

      // 2. Create Stops if provided
      if (stops && Array.isArray(stops)) {
        for (let i = 0; i < stops.length; i++) {
          const stop = stops[i];
          await tx.circuitStop.create({
            data: {
              circuitId: circuit.id,
              stopOrder: i + 1,
              destinationId: stop.destinationId,
              averageStayTime: stop.averageStayTime || '1 day',
              travelTimeToNextStop: stop.travelTimeToNextStop ? parseInt(stop.travelTimeToNextStop) : 0,
              transportOptions: stop.transportOptions || [],
              weatherSensitivity: stop.weatherSensitivity || null,
              recommendedActivities: stop.recommendedActivities || []
            }
          });
        }
      }

      // 3. Create Seasonal Info if provided
      if (seasonalInfos && Array.isArray(seasonalInfos)) {
        for (let i = 0; i < seasonalInfos.length; i++) {
          const info = seasonalInfos[i];
          await tx.seasonalInfo.create({
            data: {
              circuitId: circuit.id,
              season: info.season,
              status: info.status || 'ideal',
              warningNote: info.warningNote || null,
              tips: info.tips || []
            }
          });
        }
      }

      return circuit;
    });

    res.status(201).json({
      success: true,
      message: 'Circuit created successfully',
      data: result
    });
  } catch (error) {
    logger.error('Error creating circuit:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create circuit',
      error: error.message
    });
  }
};

// PATCH /admin/circuits/:id - Update circuit and its nested stops atomically
const updateCircuit = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      circuitName,
      slug,
      description,
      destinationState,
      tags,
      difficultyLevel,
      estimatedBudget,
      recommendedDuration,
      bestSeason,
      backpackerScore,
      coverImage,
      status,
      isFeatured,
      isTrending,
      region,
      stops,
      seasonalInfos
    } = req.body;

    const existingCircuit = await prisma.circuit.findUnique({ where: { id } });
    if (!existingCircuit) {
      return res.status(404).json({
        success: false,
        message: 'Circuit not found'
      });
    }

    const result = await prisma.$transaction(async (tx) => {
      // 1. Update the circuit metadata
      const updatedCircuit = await tx.circuit.update({
        where: { id },
        data: {
          circuitName: circuitName !== undefined ? circuitName : existingCircuit.circuitName,
          slug: slug !== undefined ? slug : existingCircuit.slug,
          description: description !== undefined ? description : existingCircuit.description,
          destinationState: destinationState !== undefined ? destinationState : existingCircuit.destinationState,
          tags: tags !== undefined ? tags : existingCircuit.tags,
          difficultyLevel: difficultyLevel !== undefined ? difficultyLevel : existingCircuit.difficultyLevel,
          estimatedBudget: estimatedBudget !== undefined ? (estimatedBudget ? parseFloat(estimatedBudget) : null) : existingCircuit.estimatedBudget,
          recommendedDuration: recommendedDuration !== undefined ? (recommendedDuration ? parseInt(recommendedDuration) : 3) : existingCircuit.recommendedDuration,
          bestSeason: bestSeason !== undefined ? bestSeason : existingCircuit.bestSeason,
          backpackerScore: backpackerScore !== undefined ? (backpackerScore ? parseFloat(backpackerScore) : 5.0) : existingCircuit.backpackerScore,
          coverImage: coverImage !== undefined ? coverImage : existingCircuit.coverImage,
          status: status !== undefined ? status : existingCircuit.status,
          isFeatured: isFeatured !== undefined ? !!isFeatured : existingCircuit.isFeatured,
          isTrending: isTrending !== undefined ? !!isTrending : existingCircuit.isTrending,
          region: region !== undefined ? region : existingCircuit.region
        }
      });

      // 2. Handle stops: Delete old ones and create new ones to ensure order and clean state
      if (stops && Array.isArray(stops)) {
        await tx.circuitStop.deleteMany({ where: { circuitId: id } });
        for (let i = 0; i < stops.length; i++) {
          const stop = stops[i];
          await tx.circuitStop.create({
            data: {
              circuitId: id,
              stopOrder: i + 1,
              destinationId: stop.destinationId,
              averageStayTime: stop.averageStayTime || '1 day',
              travelTimeToNextStop: stop.travelTimeToNextStop ? parseInt(stop.travelTimeToNextStop) : 0,
              transportOptions: stop.transportOptions || [],
              weatherSensitivity: stop.weatherSensitivity || null,
              recommendedActivities: stop.recommendedActivities || []
            }
          });
        }
      }

      // 3. Handle Seasonal Info
      if (seasonalInfos && Array.isArray(seasonalInfos)) {
        await tx.seasonalInfo.deleteMany({ where: { circuitId: id } });
        for (let i = 0; i < seasonalInfos.length; i++) {
          const info = seasonalInfos[i];
          await tx.seasonalInfo.create({
            data: {
              circuitId: id,
              season: info.season,
              status: info.status || 'ideal',
              warningNote: info.warningNote || null,
              tips: info.tips || []
            }
          });
        }
      }

      return updatedCircuit;
    });

    res.status(200).json({
      success: true,
      message: 'Circuit updated successfully',
      data: result
    });
  } catch (error) {
    logger.error('Error updating circuit:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update circuit',
      error: error.message
    });
  }
};

// DELETE /admin/circuits/:id - Delete circuit (cascade deletions handle stops and seasonalInfo)
const deleteCircuit = async (req, res) => {
  try {
    const { id } = req.params;

    const existingCircuit = await prisma.circuit.findUnique({ where: { id } });
    if (!existingCircuit) {
      return res.status(404).json({
        success: false,
        message: 'Circuit not found'
      });
    }

    await prisma.circuit.delete({ where: { id } });

    res.status(200).json({
      success: true,
      message: 'Circuit deleted successfully'
    });
  } catch (error) {
    logger.error('Error deleting circuit:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete circuit',
      error: error.message
    });
  }
};

// POST /admin/circuits/:id/duplicate - Duplicate layout to speed up authoring
const duplicateCircuit = async (req, res) => {
  try {
    const { id } = req.params;

    const circuit = await prisma.circuit.findUnique({
      where: { id },
      include: {
        stops: true,
        seasonalInfos: true
      }
    });

    if (!circuit) {
      return res.status(404).json({
        success: false,
        message: 'Circuit to duplicate not found'
      });
    }

    const uniqueId = uuidv4().substring(0, 8);
    const newName = `${circuit.circuitName} (Copy)`;
    const newSlug = `${circuit.slug}-copy-${uniqueId}`;

    const duplicatedCircuit = await prisma.$transaction(async (tx) => {
      // 1. Create duplicated circuit
      const newCircuit = await tx.circuit.create({
        data: {
          circuitName: newName,
          slug: newSlug,
          description: circuit.description,
          destinationState: circuit.destinationState,
          tags: circuit.tags,
          difficultyLevel: circuit.difficultyLevel,
          estimatedBudget: circuit.estimatedBudget,
          recommendedDuration: circuit.recommendedDuration,
          bestSeason: circuit.bestSeason,
          backpackerScore: circuit.backpackerScore,
          coverImage: circuit.coverImage,
          status: 'active', // default active
          isFeatured: false, // reset featured flags for copy
          isTrending: false,
          region: circuit.region
        }
      });

      // 2. Duplicate Stops
      for (const stop of circuit.stops) {
        await tx.circuitStop.create({
          data: {
            circuitId: newCircuit.id,
            stopOrder: stop.stopOrder,
            destinationId: stop.destinationId,
            averageStayTime: stop.averageStayTime,
            travelTimeToNextStop: stop.travelTimeToNextStop,
            transportOptions: stop.transportOptions || [],
            weatherSensitivity: stop.weatherSensitivity,
            recommendedActivities: stop.recommendedActivities || []
          }
        });
      }

      // 3. Duplicate Seasonal Info
      for (const info of circuit.seasonalInfos) {
        await tx.seasonalInfo.create({
          data: {
            circuitId: newCircuit.id,
            season: info.season,
            status: info.status,
            warningNote: info.warningNote,
            tips: info.tips || []
          }
        });
      }

      return newCircuit;
    });

    res.status(201).json({
      success: true,
      message: 'Circuit duplicated successfully',
      data: duplicatedCircuit
    });
  } catch (error) {
    logger.error('Error duplicating circuit:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to duplicate circuit',
      error: error.message
    });
  }
};

module.exports = {
  getAdminCircuits,
  createCircuit,
  updateCircuit,
  deleteCircuit,
  duplicateCircuit
};
