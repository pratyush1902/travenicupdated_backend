const prisma = require('../config/database');
const logger = require('../utils/logger');
const { stripCoordinates, sanitizeErrorMessage } = require('../utils/redactCoordinates');

const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const EXPO_PUSH_TIMEOUT_MS = 5000;
const ALLOWED_PLATFORMS = new Set(['ios', 'android', 'web', 'unknown']);

function normalizePlatform(platform) {
  const clean = String(platform || 'unknown').trim().toLowerCase();
  return ALLOWED_PLATFORMS.has(clean) ? clean : 'unknown';
}

function isExpoPushToken(token) {
  return (
    typeof token === 'string' &&
    (token.startsWith('ExponentPushToken[') || token.startsWith('ExpoPushToken[')) &&
    token.endsWith(']')
  );
}

/**
 * Registers or transfers ownership of a mobile device push token for the authenticated user.
 */
async function registerDevicePushToken({ userId, token, platform = 'unknown', deviceId = null }) {
  if (!userId) {
    throw new Error('userId is required to register push token.');
  }
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken || cleanToken.length > 512) {
    return { valid: false, error: 'A valid non-empty push token is required.' };
  }

  const normalizedPlatform = normalizePlatform(platform);
  const cleanDeviceId = typeof deviceId === 'string' && deviceId.trim()
    ? deviceId.trim().slice(0, 120)
    : null;

  const saved = await prisma.devicePushToken.upsert({
    where: { token: cleanToken },
    create: {
      userId,
      token: cleanToken,
      platform: normalizedPlatform,
      deviceId: cleanDeviceId,
    },
    update: {
      userId,
      platform: normalizedPlatform,
      ...(cleanDeviceId !== null ? { deviceId: cleanDeviceId } : {}),
    },
    select: {
      id: true,
      userId: true,
      platform: true,
      deviceId: true,
      updatedAt: true,
    },
  });

  return { valid: true, record: saved };
}

/**
 * Removes ONLY the specific device push token (by token and/or deviceId, scoped by userId).
 * Never removes tokens belonging to the user's other devices.
 */
async function removeDevicePushToken({ userId = null, token = null, deviceId = null }) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  const cleanDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!cleanToken && !cleanDeviceId) return 0;

  const orClauses = [];
  if (cleanToken) orClauses.push({ token: cleanToken });
  if (cleanDeviceId) orClauses.push({ deviceId: cleanDeviceId });

  const res = await prisma.devicePushToken.deleteMany({
    where: {
      ...(userId ? { userId } : {}),
      OR: orClauses,
    },
  });
  return res.count;
}

/**
 * Removes all device push tokens owned by the user (e.g. full logout cleanup).
 */
async function removeAllUserPushTokens(userId) {
  if (!userId) return 0;
  const res = await prisma.devicePushToken.deleteMany({
    where: { userId },
  });
  return res.count;
}

async function getUserPushTokens(userId) {
  if (!userId) return [];
  return prisma.devicePushToken.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
  });
}

async function postExpoMessages(messages) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXPO_PUSH_TIMEOUT_MS);
  try {
    const response = await fetch(EXPO_PUSH_ENDPOINT, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(messages),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Expo push gateway returned status ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends a push notification to all registered devices for a user.
 * Strips coordinates defensively from payload data before sending.
 */
async function sendPushToUser({ userId, title, body, data = {}, sendPushFn = null }) {
  const rows = await getUserPushTokens(userId);
  if (!rows.length) {
    return { sent: 0, skipped: 'no_tokens' };
  }

  const sanitizedData = stripCoordinates(data || {});
  const targets = sendPushFn ? rows : rows.filter((r) => isExpoPushToken(r.token));
  if (!targets.length) {
    return { sent: 0, skipped: 'no_expo_tokens' };
  }

  const messages = targets.map((row) => ({
    to: row.token,
    sound: 'default',
    title,
    body,
    data: sanitizedData,
    channelId: 'vtm-alerts',
  }));

  try {
    if (typeof sendPushFn === 'function') {
      await sendPushFn(messages);
    } else {
      await postExpoMessages(messages);
    }
    return { sent: messages.length };
  } catch (err) {
    logger.warn(`[Push] Failed to dispatch push notification: ${sanitizeErrorMessage(err.message)}`);
    return { sent: 0, error: sanitizeErrorMessage(err.message) };
  }
}

module.exports = {
  isExpoPushToken,
  normalizePlatform,
  registerDevicePushToken,
  removeDevicePushToken,
  removeAllUserPushTokens,
  getUserPushTokens,
  sendPushToUser,
};
