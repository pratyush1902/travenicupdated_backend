const prisma = require('../config/database');
const logger = require('../utils/logger');

/**
 * POST /subscription/upgrade
 * Sets the user's plan to PRO.
 */
async function upgradePlan(req, res) {
  try {
    const updatedUser = await prisma.user.update({
      where: { id: req.user.userId },
      data: {
        plan: 'PRO',
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        plan: true,
      },
    });

    logger.info(`User ${req.user.userId} upgraded to PRO.`);

    return res.status(200).json({
      message: 'Successfully upgraded to Pro plan!',
      user: {
        id: updatedUser.id,
        name: updatedUser.fullName,
        email: updatedUser.email,
        plan: updatedUser.plan,
      },
    });
  } catch (error) {
    logger.error('upgradePlan error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = { upgradePlan };
