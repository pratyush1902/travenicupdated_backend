const prisma = require('../config/database');
const logger = require('../utils/logger');
const vtm = require('../services/vtm.service');

// GET /notifications?limit=&unreadOnly=true
async function listNotifications(req, res) {
    try {
        const userId = req.user.userId;
        const limit = Math.min(parseInt(req.query.limit) || 30, 100);
        const unreadOnly = req.query.unreadOnly === 'true';

        const [notifications, unreadCount] = await Promise.all([
            prisma.notification.findMany({
                where: { userId, ...(unreadOnly ? { readAt: null } : {}) },
                orderBy: { createdAt: 'desc' },
                take: limit,
            }),
            prisma.notification.count({ where: { userId, readAt: null } }),
        ]);

        return res.status(200).json({ notifications, unreadCount });
    } catch (error) {
        logger.error('listNotifications error:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}

// PATCH /notifications/:id/read
async function markRead(req, res) {
    try {
        const { count } = await prisma.notification.updateMany({
            where: { id: req.params.id, userId: req.user.userId, readAt: null },
            data: { readAt: new Date() },
        });
        return res.status(200).json({ success: true, updated: count });
    } catch (error) {
        logger.error('markRead error:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}

// POST /notifications/read-all
async function markAllRead(req, res) {
    try {
        const { count } = await prisma.notification.updateMany({
            where: { userId: req.user.userId, readAt: null },
            data: { readAt: new Date() },
        });
        return res.status(200).json({ success: true, updated: count });
    } catch (error) {
        logger.error('markAllRead error:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}

// POST /notifications/vtm/test-run — run all VTM cycles now for this user.
// Dedupe still applies: running twice creates nothing new, demonstrating
// the anti-spam guarantees.
async function testRun(req, res) {
    try {
        const created = await vtm.runAllForUser(req.user.userId);
        return res.status(200).json({
            message: created.length
                ? `VTM produced ${created.length} notification(s).`
                : 'VTM ran but produced nothing new — either no ONGOING/upcoming trip, or everything relevant was already sent (dedupe).',
            notifications: created,
        });
    } catch (error) {
        logger.error('vtm testRun error:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}

module.exports = { listNotifications, markRead, markAllRead, testRun };
