const { getRedisClient } = require('../config/redis');
const logger = require('../utils/logger');

// In-memory fallback when Redis is unavailable (per-instance, best effort)
const memoryBuckets = new Map();

function memoryIncr(key, windowSeconds) {
    const now = Date.now();
    const entry = memoryBuckets.get(key);
    if (!entry || entry.resetAt <= now) {
        memoryBuckets.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
        return 1;
    }
    entry.count += 1;
    return entry.count;
}

// Periodic cleanup so the fallback map can't grow unbounded
setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of memoryBuckets) {
        if (entry.resetAt <= now) memoryBuckets.delete(key);
    }
}, 60000).unref();

async function incrementCounter(key, windowSeconds) {
    const redis = getRedisClient();
    if (redis) {
        try {
            const count = await redis.incr(key);
            if (count === 1) await redis.expire(key, windowSeconds);
            return count;
        } catch (err) {
            logger.warn('Rate limiter Redis error, using in-memory fallback:', err.message);
        }
    }
    return memoryIncr(key, windowSeconds);
}

/**
 * Fixed-window rate limiter keyed by authenticated user (falls back to IP).
 * `sse: true` responds with an SSE error event instead of a JSON 429, so
 * EventSource clients receive a readable message instead of a generic
 * connection failure.
 */
function createRateLimiter({ windowSeconds, max, prefix, message, sse = false, keyFn = null }) {
    return async function rateLimiter(req, res, next) {
        try {
            const identity = typeof keyFn === 'function'
                ? keyFn(req)
                : (req.user?.userId || req.ip);
            const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
            const key = `rl:${prefix}:${identity}:${bucket}`;

            const count = await incrementCounter(key, windowSeconds);

            if (count > max) {
                const retryAfter = windowSeconds - (Math.floor(Date.now() / 1000) % windowSeconds);
                logger.warn(`Rate limit hit [${prefix}] for ${identity} (${count}/${max})`);

                if (sse && req.headers.accept?.includes('text/event-stream')) {
                    // EventSource only processes 200 responses, so deliver the
                    // rate-limit message as an SSE error event instead of a 429
                    res.writeHead(200, {
                        'Content-Type': 'text/event-stream',
                        'Cache-Control': 'no-cache',
                    });
                    res.write(`event: error\ndata: ${JSON.stringify({ error: message, rateLimited: true, retryAfterSeconds: retryAfter })}\n\n`);
                }

                res.set('Retry-After', String(retryAfter));
                return res.status(429).json({ error: message, retryAfterSeconds: retryAfter });
            }

            return next();
        } catch (err) {
            // Never block traffic because the limiter itself failed
            logger.warn('Rate limiter error (allowing request):', err.message);
            return next();
        }
    };
}

// Burst control: 5 generations per minute per user
const aiBurstLimiter = createRateLimiter({
    windowSeconds: 60,
    max: 5,
    prefix: 'ai:burst',
    message: 'You are generating itineraries too quickly. Please wait a minute and try again.',
    sse: true,
});

// Daily quota: 40 generations per day per user (protects the Groq token budget)
const aiDailyLimiter = createRateLimiter({
    windowSeconds: 86400,
    max: 40,
    prefix: 'ai:daily',
    message: 'Daily AI generation limit reached. Your quota resets tomorrow.',
});

// Auth rate limiters (protects against credential stuffing & OTP flooding)
const authLoginLimiter = createRateLimiter({
    windowSeconds: 900, // 15 mins
    max: 10,
    prefix: 'auth:login',
    message: 'Too many login attempts. Please try again after 15 minutes.',
});

const authLoginEmailLimiter = createRateLimiter({
    windowSeconds: 900, // 15 mins
    max: 5,
    prefix: 'auth:login:email',
    message: 'Too many login attempts for this account. Please wait 15 minutes.',
    keyFn: (req) => String(req.body?.email || req.ip || 'anon').trim().toLowerCase(),
});

const authRegisterLimiter = createRateLimiter({
    windowSeconds: 3600, // 1 hour
    max: 10,
    prefix: 'auth:register',
    message: 'Too many accounts created from this IP. Please try again later.',
});

const otpSendLimiter = createRateLimiter({
    windowSeconds: 3600, // 1 hour
    max: 8,
    prefix: 'auth:otp:send',
    message: 'Too many verification code requests. Please try again after an hour.',
});

const otpVerifyLimiter = createRateLimiter({
    windowSeconds: 900, // 15 mins
    max: 15,
    prefix: 'auth:otp:verify',
    message: 'Too many verification attempts. Please wait 15 minutes.',
});

module.exports = {
    createRateLimiter,
    aiBurstLimiter,
    aiDailyLimiter,
    authLoginLimiter,
    authLoginEmailLimiter,
    authRegisterLimiter,
    otpSendLimiter,
    otpVerifyLimiter,
};
