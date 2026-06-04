const prisma = require('../config/database');
const logger = require('../utils/logger');

// ---------- Get Current User ----------
async function getMe(req, res) {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        role: true,
        isVerified: true,
        avatarUrl: true,
        createdAt: true,
      },
    });

    const activeTripCount = await prisma.trip.count({
      where: { userId: req.user.userId, status: { not: 'COMPLETED' } }
    });

    return res.status(200).json({
      user: {
        id: user.id,
        name: user.fullName,
        email: user.email,
        phone: user.phone,
        role: user.role,
        plan: user.plan,
        activeTripCount,
        aiGenerationsCount: user.aiGenerationsCount,
        isVerified: user.isVerified,
        avatarUrl: user.avatarUrl,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    logger.error('GetMe error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ---------- Update User Profile ----------
async function updateProfile(req, res) {
  try {
    const { fullName, phone } = req.body;

    const updatedUser = await prisma.user.update({
      where: { id: req.user.userId },
      data: {
        fullName: fullName || undefined,
        phone: phone || undefined,
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        role: true,
        plan: true,
        aiGenerationsCount: true,
        avatarUrl: true,
      },
    });

    return res.status(200).json({
      message: 'Profile updated successfully.',
      user: {
        id: updatedUser.id,
        name: updatedUser.fullName,
        email: updatedUser.email,
        phone: updatedUser.phone,
        role: updatedUser.role,
        plan: updatedUser.plan,
        aiGenerationsCount: updatedUser.aiGenerationsCount,
        avatarUrl: updatedUser.avatarUrl,
      },
    });
  } catch (error) {
    logger.error('UpdateProfile error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = { getMe, updateProfile };
