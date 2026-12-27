const prisma = require('../config/database');
const logger = require('../utils/logger');

// ─── Tier configuration (single source of truth) ─────────────────────────

const SINGLE_TRIP_PRICE_INR = 99;
const TRIP_PASS_PRICE_INR = 499;

const FREE_LIMITS = {
    maxTrips: 1,
    maxTripLengthDays: 5,
    maxDestinations: 1,
    allowCircuits: false,
    maxAiGenerationsPerTrip: 5,
    maxAiGenerations: 5,
};

const PREMIUM_LIMITS = {
    maxTripLengthDays: 21,
    maxDestinations: 10,
    allowCircuits: true,
};

function upgradePayload(reason, tripId = null, extra = {}) {
    const allowSingleTrip = extra.allowSingleTrip !== undefined ? extra.allowSingleTrip : !tripId;
    return {
        error: reason,
        upgradeRequired: true,
        product: allowSingleTrip ? 'SINGLE_TRIP_OR_PASS' : 'TRIP_PASS',
        recommendedProduct: allowSingleTrip ? 'EXTRA_SLOT' : 'TRIP_PASS',
        singleTripPriceInr: SINGLE_TRIP_PRICE_INR,
        tripPassPriceInr: TRIP_PASS_PRICE_INR,
        priceInr: allowSingleTrip ? SINGLE_TRIP_PRICE_INR : TRIP_PASS_PRICE_INR,
        allowSingleTrip,
        tripId,
        ...extra,
    };
}

// ─── Queries ─────────────────────────────────────────────────────────────

async function getUser(userId) {
    return prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, plan: true, extraItinerarySlots: true, aiGenerationsCount: true },
    });
}

function isLegacyPro(user) {
    return user?.plan === 'PRO';
}

async function hasPassForTrip(userId, tripId) {
    if (!tripId) return false;
    const where = { tripId, status: 'ATTACHED' };
    if (userId) where.userId = userId;
    const pass = await prisma.tripPass.findFirst({
        where,
        select: { id: true },
    });
    return !!pass;
}

async function findUnattachedPass(userId, tx = prisma) {
    return tx.tripPass.findFirst({
        where: { userId, status: 'UNATTACHED' },
        orderBy: { createdAt: 'asc' },
    });
}

async function attachPassToTrip(userId, tripId, tx = prisma) {
    const pass = await findUnattachedPass(userId, tx);
    if (!pass) return null;
    return tx.tripPass.update({
        where: { id: pass.id },
        data: { tripId, status: 'ATTACHED', attachedAt: new Date() },
    });
}

/**
 * Full entitlement snapshot for a user — consumed by the frontend to render
 * paywalls/limits without hardcoding tier rules client-side.
 */
async function getEntitlements(userId) {
    const user = await getUser(userId);
    if (!user) return null;

    const [tripCount, unattachedPasses, attachedPasses] = await Promise.all([
        prisma.trip.count({ where: { userId } }),
        prisma.tripPass.count({ where: { userId, status: 'UNATTACHED' } }),
        prisma.tripPass.findMany({ where: { userId, status: 'ATTACHED' }, select: { tripId: true } }),
    ]);

    const pro = isLegacyPro(user);
    const extraSlots = user.extraItinerarySlots || 0;
    const freeTripAllowance = FREE_LIMITS.maxTrips + extraSlots;
    const allowedAiGenerations = FREE_LIMITS.maxAiGenerationsPerTrip * freeTripAllowance;
    const freeTripsRemaining = pro ? null : Math.max(0, freeTripAllowance - tripCount);

    return {
        plan: pro ? 'PRO' : 'FREE',
        isLegacyPro: pro,
        singleTripPriceInr: SINGLE_TRIP_PRICE_INR,
        tripPassPriceInr: TRIP_PASS_PRICE_INR,
        freeLimits: FREE_LIMITS,
        premiumLimits: PREMIUM_LIMITS,
        tripCount,
        extraItinerarySlots: extraSlots,
        freeTripAllowance,
        freeTripsRemaining,
        canCreateTrip: pro || (freeTripsRemaining > 0) || unattachedPasses > 0,
        unattachedPasses,
        passCoveredTripIds: attachedPasses.map(p => p.tripId).filter(Boolean),
        aiGenerationsUsed: user.aiGenerationsCount || 0,
        freeAiGenerationsAllowed: pro ? null : allowedAiGenerations,
        freeAiGenerationsRemaining: pro ? null : Math.max(0, allowedAiGenerations - (user.aiGenerationsCount || 0)),
        marketplaceBookingFree: true,
    };
}

/**
 * Shared serializer helper for auth/user endpoints so frontend auth state
 * consistently carries tier quota and entitlements.
 */
async function getUserEntitlementSummary(userId) {
    const [activeTripCount, entitlements, userMeta] = await Promise.all([
        prisma.trip.count({ where: { userId, status: { not: 'COMPLETED' } } }),
        getEntitlements(userId),
        getUser(userId),
    ]);
    return {
        plan: userMeta?.plan || 'FREE',
        extraItinerarySlots: userMeta?.extraItinerarySlots || 0,
        aiGenerationsCount: userMeta?.aiGenerationsCount || 0,
        activeTripCount,
        entitlements,
    };
}

// ─── Enforcement gates ───────────────────────────────────────────────────

/**
 * Gate for trip creation. Returns { allowed, status, body?, consumePass }.
 * consumePass=true means an unattached pass must be attached to the new trip
 * inside the creation transaction.
 */
async function checkTripCreation(userId, { totalDays = 1, destinationCount = 1, isCircuit = false, applyTripPass = false }) {
    const user = await getUser(userId);
    if (!user) return { allowed: false, status: 401, body: { error: 'User not found.' } };
    if (isLegacyPro(user)) return { allowed: true, consumePass: false };

    const [tripCount, unattachedPass] = await Promise.all([
        prisma.trip.count({ where: { userId } }),
        findUnattachedPass(userId),
    ]);

    const freeTripAllowance = FREE_LIMITS.maxTrips + (user.extraItinerarySlots || 0);
    const hasFreeSlot = tripCount < freeTripAllowance;
    const needsPremiumFeatures =
        isCircuit ||
        totalDays > FREE_LIMITS.maxTripLengthDays ||
        destinationCount > FREE_LIMITS.maxDestinations;

    // Hard ceiling even for premium
    if (totalDays > PREMIUM_LIMITS.maxTripLengthDays) {
        return { allowed: false, status: 400, body: { error: `Trips are limited to ${PREMIUM_LIMITS.maxTripLengthDays} days.` } };
    }

    if (!hasFreeSlot && !unattachedPass) {
        return {
            allowed: false,
            status: 402,
            body: {
                ...upgradePayload(
                    needsPremiumFeatures
                        ? `You have used your free trip and selected Whole Trip Pass features. Get Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) for all features enabled.`
                        : `You have used your 1 free trip. Buy Single Trip Generation (₹${SINGLE_TRIP_PRICE_INR}) for 1 more trip, or Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) for all features enabled.`,
                    null,
                    {
                        allowSingleTrip: !needsPremiumFeatures,
                        limitReached: true,
                        currentPlan: user.plan,
                        allowedTrips: freeTripAllowance,
                    }
                ),
            },
        };
    }

    if (needsPremiumFeatures && !unattachedPass) {
        const reason = isCircuit
            ? `Backpacker circuits need a Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) with all features enabled.`
            : totalDays > FREE_LIMITS.maxTripLengthDays
                ? `Free trips are limited to ${FREE_LIMITS.maxTripLengthDays} days. Get a Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) for trips up to ${PREMIUM_LIMITS.maxTripLengthDays} days with all features enabled.`
                : `Multi-destination trips require a Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) with all features enabled.`;
        return {
            allowed: false,
            status: 402,
            body: upgradePayload(reason, null, { allowSingleTrip: false, currentPlan: user.plan }),
        };
    }

    // Attach an unattached Trip Pass when the trip consumes a pass slot, exceeds free limits, or opts in
    return {
        allowed: true,
        consumePass: Boolean(unattachedPass && (!hasFreeSlot || needsPremiumFeatures || applyTripPass)),
    };
}

/**
 * Gate for AI itinerary generation. tripId (optional) links the generation to
 * a pass-covered trip, unlocking premium generation for it.
 */
async function checkGeneration(userId, { tripId, tripLength = 1, destinationCount = 1, isCircuit = false }) {
    const user = await getUser(userId);
    if (!user) return { allowed: false, status: 401, body: { error: 'User not found.' } };
    if (isLegacyPro(user)) return { allowed: true };

    if (tripId && await hasPassForTrip(null, tripId)) return { allowed: true };

    if (tripLength > PREMIUM_LIMITS.maxTripLengthDays) {
        return { allowed: false, status: 400, body: { error: `Trips are limited to ${PREMIUM_LIMITS.maxTripLengthDays} days.` } };
    }

    const [tripCount, unattachedPass] = await Promise.all([
        prisma.trip.count({ where: { userId } }),
        findUnattachedPass(userId),
    ]);

    // An unattached Whole Trip Pass (bought pre-trip) unlocks premium generation
    if (unattachedPass) return { allowed: true };

    const freeTripAllowance = FREE_LIMITS.maxTrips + (user.extraItinerarySlots || 0);
    const hasFreeSlot = tripCount < freeTripAllowance;
    const needsPremiumFeatures =
        (isCircuit && !FREE_LIMITS.allowCircuits) ||
        destinationCount > FREE_LIMITS.maxDestinations ||
        tripLength > FREE_LIMITS.maxTripLengthDays;

    // Generating a brand-new trip without an existing tripId requires an available slot or Trip Pass
    if (!tripId && !hasFreeSlot) {
        return {
            allowed: false,
            status: 402,
            body: upgradePayload(
                needsPremiumFeatures
                    ? `You have used your free trip. Get a Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) for another trip with all features enabled.`
                    : `You have used your 1 free trip. Buy Single Trip Generation (₹${SINGLE_TRIP_PRICE_INR}) for 1 more trip or Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) for all features enabled.`,
                null,
                {
                    allowSingleTrip: !needsPremiumFeatures,
                    limitReached: true,
                    currentPlan: user.plan,
                    allowedTrips: freeTripAllowance,
                }
            ),
        };
    }

    // Feature-level limits require the ₹499 Whole Trip Pass
    if (isCircuit && !FREE_LIMITS.allowCircuits) {
        return {
            allowed: false,
            status: 402,
            body: upgradePayload(`Backpacker circuits require a Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}).`, tripId, { allowSingleTrip: false }),
        };
    }
    if (destinationCount > FREE_LIMITS.maxDestinations) {
        return {
            allowed: false,
            status: 402,
            body: upgradePayload(`Multi-destination itineraries require a Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}).`, tripId, { allowSingleTrip: false }),
        };
    }
    if (tripLength > FREE_LIMITS.maxTripLengthDays) {
        return {
            allowed: false,
            status: 402,
            body: upgradePayload(`Standard trips are limited to ${FREE_LIMITS.maxTripLengthDays} days. Get a Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) for up to ${PREMIUM_LIMITS.maxTripLengthDays} days.`, tripId, { allowSingleTrip: false }),
        };
    }

    const allowedAiGenerations = FREE_LIMITS.maxAiGenerationsPerTrip * freeTripAllowance;
    if ((user.aiGenerationsCount || 0) >= allowedAiGenerations) {
        return {
            allowed: false,
            status: 402,
            body: upgradePayload(
                `You have used your ${allowedAiGenerations} included AI itinerary generations. Get a Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) for unlimited regenerations on this trip.`,
                tripId,
                { allowSingleTrip: !tripId }
            ),
        };
    }

    return { allowed: true };
}

/**
 * Gate for premium trip features included in the Whole Trip Pass (₹499).
 * Unlocks when the user is legacy PRO or the trip has an attached Trip Pass.
 */
async function checkTripFeatureAccess(userId, tripId, featureName = 'This feature') {
    const user = await getUser(userId);
    if (!user) return { allowed: false, status: 401, body: { error: 'User not found.' } };
    if (isLegacyPro(user)) return { allowed: true };

    if (tripId) {
        const covered = await hasPassForTrip(null, tripId);
        if (covered) return { allowed: true };
    } else {
        // When no specific tripId is bound, check if the user holds an active Trip Pass
        const anyAttached = await prisma.tripPass.findFirst({
            where: { userId, status: 'ATTACHED' },
            select: { id: true },
        });
        if (anyAttached) return { allowed: true };
    }

    return {
        allowed: false,
        status: 402,
        body: upgradePayload(
            `${featureName} requires a Whole Trip Pass (₹${TRIP_PASS_PRICE_INR}) to enable all features for this trip.`,
            tripId || null,
            { allowSingleTrip: false, feature: featureName }
        ),
    };
}

module.exports = {
    SINGLE_TRIP_PRICE_INR,
    TRIP_PASS_PRICE_INR,
    FREE_LIMITS,
    PREMIUM_LIMITS,
    upgradePayload,
    getEntitlements,
    getUserEntitlementSummary,
    checkTripCreation,
    checkGeneration,
    checkTripFeatureAccess,
    hasPassForTrip,
    findUnattachedPass,
    attachPassToTrip,
};
