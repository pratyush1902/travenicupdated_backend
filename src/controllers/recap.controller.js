const prisma = require('../config/database');
const logger = require('../utils/logger');
const { buildRecap } = require('../services/recap.service');
const { checkTripFeatureAccess } = require('../services/entitlement.service');

// GET /trips/:tripId/recap?refresh=true — owner/member only
async function getTripRecap(req, res) {
    try {
        const { tripId } = req.params;
        const userId = req.user.userId;

        const trip = await prisma.trip.findFirst({
            where: { id: tripId, OR: [{ userId }, { members: { some: { userId } } }] },
            select: { id: true },
        });
        if (!trip) return res.status(404).json({ error: 'Trip not found or access denied.' });

        const featureGate = await checkTripFeatureAccess(userId, tripId, 'Automated Trip Story Recap');
        if (!featureGate.allowed) return res.status(featureGate.status).json(featureGate.body);

        const recap = await buildRecap(tripId, { refresh: req.query.refresh === 'true' });
        return res.status(200).json({ recap });
    } catch (error) {
        logger.error('getTripRecap error:', error);
        return res.status(500).json({ error: 'Failed to build recap.' });
    }
}

// GET /shared/trip/:token/recap — public, via existing share tokens
async function getSharedRecap(req, res) {
    try {
        const { token } = req.params;
        const shareToken = await prisma.tripShareToken.findUnique({ where: { token } });
        if (!shareToken || new Date() > shareToken.expiresAt) {
            return res.status(404).json({ error: 'Share link expired or invalid.' });
        }

        const recap = await buildRecap(shareToken.tripId);
        if (!recap) return res.status(404).json({ error: 'Trip not found.' });
        return res.status(200).json({ recap });
    } catch (error) {
        logger.error('getSharedRecap error:', error);
        return res.status(500).json({ error: 'Failed to load recap.' });
    }
}

module.exports = { getTripRecap, getSharedRecap };
