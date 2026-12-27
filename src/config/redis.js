const { Redis } = require('@upstash/redis');
const logger = require('../utils/logger');

let redis = null;
let isConnected = false;

function getRedisClient() {
  if (redis) return redis;

  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    try {
      redis = new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
      });
      isConnected = true;
      logger.info('✅ Upstash Redis connected (REST)');
    } catch (err) {
      logger.warn('Redis initialization failed:', err.message);
    }
  } else {
    logger.warn('UPSTASH_REDIS_REST_URL or TOKEN not found in .env (Cache disabled)');
  }

  return redis;
}

/**
 * Gracefully checks if Redis is available before operations.
 * Returns null if Redis is down — callers should handle gracefully.
 */
async function safeGet(key) {
  try {
    if (!isConnected || !redis) return null;
    return await redis.get(key);
  } catch (err) {
    return null;
  }
}

async function safeSet(key, value, ttlSeconds = 86400) {
  try {
    if (!isConnected || !redis) return false;
    await redis.set(key, value, { ex: ttlSeconds });
    return true;
  } catch (err) {
    return false;
  }
}

async function safeDel(key) {
  try {
    if (!isConnected || !redis) return false;
    await redis.del(key);
    return true;
  } catch (err) {
    return false;
  }
}

async function disconnectRedis() {
  // Upstash REST client doesn't need to be explicitly disconnected
  redis = null;
  isConnected = false;
}

module.exports = { getRedisClient, safeGet, safeSet, safeDel, disconnectRedis };
