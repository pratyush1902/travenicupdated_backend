const Redis = require('ioredis');
const logger = require('../utils/logger');

const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

let redis = null;
let isConnected = false;

function getRedisClient() {
  if (redis) return redis;

  redis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 3,
    retryStrategy(times) {
      if (times > 5) {
        logger.warn('Redis: Max retries reached, stopping reconnection.');
        return null; // Stop retrying
      }
      return Math.min(times * 200, 2000);
    },
    lazyConnect: true,
  });

  redis.on('connect', () => {
    isConnected = true;
    logger.info('✅ Redis connected');
  });

  redis.on('error', (err) => {
    isConnected = false;
    logger.warn('Redis error (non-fatal, AI will work without cache):', err.message);
  });

  redis.on('close', () => {
    isConnected = false;
  });

  // Try connecting, but don't crash if Redis is down
  redis.connect().catch((err) => {
    logger.warn('Redis connection failed (AI will work without cache):', err.message);
  });

  return redis;
}

const memoryCache = new Map();

/**
 * Gracefully checks if Redis is available before operations.
 * Falls back to an in-memory Map if Redis is offline/disconnected.
 */
async function safeGet(key) {
  try {
    if (!isConnected) {
      return memoryCache.get(key) || null;
    }
    return await redis.get(key);
  } catch {
    return null;
  }
}

async function safeSet(key, value, ttlSeconds = 86400) {
  try {
    if (!isConnected) {
      memoryCache.set(key, value);
      setTimeout(() => memoryCache.delete(key), ttlSeconds * 1000);
      return true;
    }
    await redis.set(key, value, 'EX', ttlSeconds);
    return true;
  } catch {
    return false;
  }
}

async function safeDel(key) {
  try {
    if (!isConnected) {
      memoryCache.delete(key);
      return true;
    }
    await redis.del(key);
    return true;
  } catch {
    return false;
  }
}

async function disconnectRedis() {
  if (redis) {
    await redis.quit().catch(() => {});
    redis = null;
    isConnected = false;
  }
}

module.exports = { getRedisClient, safeGet, safeSet, safeDel, disconnectRedis };
