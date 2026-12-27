const prisma = require('../config/database');
const logger = require('../utils/logger');

/** Recompute the spot's aggregate rating from all reviews (data flywheel: feeds AI importance scoring). */
async function refreshSpotAggregates(tx, spotId) {
    const agg = await tx.spotReview.aggregate({
        where: { spotId },
        _avg: { rating: true },
        _count: { rating: true },
    });
    await tx.travelSpot.update({
        where: { id: spotId },
        data: {
            reviewScore: agg._count.rating > 0 ? Math.round(agg._avg.rating * 10) / 10 : 4.5,
            reviewCount: agg._count.rating,
        },
    });
}

// POST /spots/:spotId/reviews — only travelers who actually visited may review
async function upsertReview(req, res) {
    try {
        const userId = req.user.userId;
        const { spotId } = req.params;
        const { rating, text, tripId } = req.body;

        const parsedRating = parseInt(rating);
        if (!parsedRating || parsedRating < 1 || parsedRating > 5) {
            return res.status(400).json({ error: 'rating must be an integer between 1 and 5.' });
        }
        if (text && String(text).length > 500) {
            return res.status(400).json({ error: 'Review text is limited to 500 characters.' });
        }

        const spot = await prisma.travelSpot.findUnique({ where: { id: spotId }, select: { id: true } });
        if (!spot) return res.status(404).json({ error: 'Spot not found.' });

        // Verified-visitor rule: must have a SpotVisit record for this spot
        const visit = await prisma.spotVisit.findFirst({ where: { userId, spotId } });
        if (!visit) {
            return res.status(403).json({
                error: 'Only travelers who marked this spot as visited can review it.',
                requiresVisit: true,
            });
        }

        const review = await prisma.$transaction(async (tx) => {
            const saved = await tx.spotReview.upsert({
                where: { userId_spotId: { userId, spotId } },
                create: { userId, spotId, tripId: tripId || visit.tripId || null, rating: parsedRating, text: text || null },
                update: { rating: parsedRating, text: text || null },
            });
            await refreshSpotAggregates(tx, spotId);
            return saved;
        });

        return res.status(201).json({ review });
    } catch (error) {
        logger.error('upsertReview error:', error);
        return res.status(500).json({ error: 'Failed to save review.' });
    }
}

// GET /spots/:spotId/reviews — public
async function listReviews(req, res) {
    try {
        const { spotId } = req.params;
        const limit = Math.min(parseInt(req.query.limit) || 20, 100);

        const [reviews, spot] = await Promise.all([
            prisma.spotReview.findMany({
                where: { spotId },
                orderBy: { createdAt: 'desc' },
                take: limit,
                include: { user: { select: { fullName: true, avatarUrl: true } } },
            }),
            prisma.travelSpot.findUnique({ where: { id: spotId }, select: { reviewScore: true, reviewCount: true } }),
        ]);

        return res.status(200).json({
            averageRating: spot?.reviewScore ?? null,
            reviewCount: spot?.reviewCount ?? 0,
            reviews: reviews.map(r => ({
                id: r.id,
                rating: r.rating,
                text: r.text,
                createdAt: r.createdAt,
                author: { name: r.user?.fullName || 'Traveler', avatarUrl: r.user?.avatarUrl || null },
            })),
        });
    } catch (error) {
        logger.error('listReviews error:', error);
        return res.status(500).json({ error: 'Failed to load reviews.' });
    }
}

// GET /spots/:spotId/reviews/me — the caller's own review (for edit UI)
async function getMyReview(req, res) {
    try {
        const review = await prisma.spotReview.findUnique({
            where: { userId_spotId: { userId: req.user.userId, spotId: req.params.spotId } },
        });
        return res.status(200).json({ review });
    } catch (error) {
        logger.error('getMyReview error:', error);
        return res.status(500).json({ error: 'Failed to load review.' });
    }
}

// DELETE /spots/:spotId/reviews — remove own review
async function deleteReview(req, res) {
    try {
        const userId = req.user.userId;
        const { spotId } = req.params;

        await prisma.$transaction(async (tx) => {
            await tx.spotReview.deleteMany({ where: { userId, spotId } });
            await refreshSpotAggregates(tx, spotId);
        });

        return res.status(200).json({ success: true });
    } catch (error) {
        logger.error('deleteReview error:', error);
        return res.status(500).json({ error: 'Failed to delete review.' });
    }
}

module.exports = { upsertReview, listReviews, getMyReview, deleteReview };
