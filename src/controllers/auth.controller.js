const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const prisma = require('../config/database');
const logger = require('../utils/logger');
const { safeGet, safeSet, safeDel } = require('../config/redis');
const { sendOtpEmail } = require('../utils/email');
const { getUserEntitlementSummary } = require('../services/entitlement.service');
const { removeDevicePushToken } = require('../services/push.service');

const COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days

// ---------- Helper ----------
function generateToken(userId, role) {
  const secret = process.env.JWT_SECRET;
  const expiresIn = process.env.JWT_EXPIRES_IN || '7d';
  return jwt.sign({ userId, role }, secret, { expiresIn });
}

function setTokenCookie(res, token) {
  res.cookie('token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: COOKIE_MAX_AGE,
  });
}

// ---------- Register ----------
function makeReferralCode(name) {
  const base = String(name || 'trav').replace(/[^a-zA-Z]/g, '').slice(0, 6).toUpperCase() || 'TRAV';
  return `${base}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
}

async function register(req, res) {
  try {
    const { name, email, phone, password, referralCode } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email, and password are required.' });
    }

    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    // Referral: reward both sides with an extra itinerary slot
    let referrer = null;
    if (referralCode) {
      referrer = await prisma.user.findUnique({ where: { referralCode: String(referralCode).trim().toUpperCase() } });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const user = await prisma.user.create({
      data: {
        fullName: name,
        email,
        phone: phone || null,
        passwordHash,
        referralCode: makeReferralCode(name),
        referredBy: referrer?.id || null,
        extraItinerarySlots: referrer ? 1 : 0,
      },
    });

    if (referrer) {
      await prisma.user.update({
        where: { id: referrer.id },
        data: { extraItinerarySlots: { increment: 1 } },
      }).catch(err => logger.warn('Failed to credit referrer:', err.message));
      logger.info(`Referral applied: ${referrer.email} → ${user.email} (+1 slot each)`);
    }

    const token = generateToken(user.id, user.role);
    setTokenCookie(res, token);

    logger.info(`New user registered: ${user.email}`);
    const entitlementSummary = await getUserEntitlementSummary(user.id).catch(() => ({}));

    return res.status(201).json({
      message: 'Registration successful.',
      user: {
        id: user.id,
        name: user.fullName,
        email: user.email,
        phone: user.phone,
        age: user.age,
        city: user.city,
        country: user.country,
        isProfileComplete: user.isProfileComplete,
        role: user.role,
        referralApplied: !!referrer,
        ...entitlementSummary,
      },
      token,
    });
  } catch (error) {
    logger.error('Register error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ---------- Login ----------
async function login(req, res) {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = generateToken(user.id, user.role);
    setTokenCookie(res, token);

    logger.info(`User logged in: ${user.email}`);

    const isComplete = user.isProfileComplete || Boolean(user.age && user.city && user.country);
    const entitlementSummary = await getUserEntitlementSummary(user.id).catch(() => ({}));

    return res.status(200).json({
      message: 'Login successful.',
      user: {
        id: user.id,
        name: user.fullName,
        email: user.email,
        phone: user.phone,
        age: user.age,
        city: user.city,
        country: user.country,
        isProfileComplete: isComplete,
        role: user.role,
        avatarUrl: user.avatarUrl,
        ...entitlementSummary,
      },
      token,
    });
  } catch (error) {
    logger.error('Login error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ---------- Logout ----------
async function logout(req, res) {
  try {
    let token = null;
    const authHeader = req.headers?.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else if (req.cookies?.token) {
      token = req.cookies.token;
    }

    if (token && process.env.JWT_SECRET) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded?.userId) {
          const pushToken = req.body?.pushToken || null;
          const deviceId = req.body?.deviceId || null;
          if (pushToken || deviceId) {
            await removeDevicePushToken({
              userId: decoded.userId,
              token: pushToken,
              deviceId,
            });
          }
          await prisma.tripLiveLocation.deleteMany({
            where: { userId: decoded.userId },
          });
        }
      } catch (_jwtErr) {
        // Non-fatal: logout still succeeds cleanly even if JWT is already expired/invalid
      }
    }
  } catch (err) {
    logger.warn('Logout cleanup warning:', err.message);
  }

  res.clearCookie('token');
  return res.status(200).json({ message: 'Logged out successfully.' });
}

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
        age: true,
        city: true,
        country: true,
        isProfileComplete: true,
        role: true,
        avatarUrl: true,
        referralCode: true,
        locationConsentGranted: true,
        locationConsentAt: true,
        locationConsentVersion: true,
        locationRevokedAt: true,
        TravelerDNAProfile: { where: { isCurrent: true } },
        createdAt: true,
      },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    // Lazily backfill referral codes for accounts created before referrals
    let referralCode = user.referralCode;
    if (!referralCode) {
      referralCode = makeReferralCode(user.fullName);
      await prisma.user.update({ where: { id: user.id }, data: { referralCode } })
        .catch(() => { referralCode = null; });
    }
    const referredCount = await prisma.user.count({ where: { referredBy: user.id } });
    const entitlementSummary = await getUserEntitlementSummary(user.id).catch(() => ({}));

    const isComplete = user.isProfileComplete || Boolean(user.age && user.city && user.country);

    return res.status(200).json({
      user: {
        id: user.id,
        name: user.fullName,
        email: user.email,
        phone: user.phone,
        age: user.age,
        city: user.city,
        country: user.country,
        isProfileComplete: isComplete,
        role: user.role,
        avatarUrl: user.avatarUrl,
        travelerDna: user.TravelerDNAProfile?.[0] || null,
        locationConsent: {
          granted: Boolean(user.locationConsentGranted),
          grantedAt: user.locationConsentAt,
          version: user.locationConsentVersion,
          revokedAt: user.locationRevokedAt,
        },
        createdAt: user.createdAt,
        referralCode,
        referredCount,
        ...entitlementSummary,
      },
    });
  } catch (error) {
    logger.error('getMe error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// In-memory OTP storage fallback
const inMemoryOtpStore = new Map();

// Clean up expired OTPs periodically
setInterval(() => {
  const now = Date.now();
  for (const [key, data] of inMemoryOtpStore.entries()) {
    if (data.expiresAt < now) {
      inMemoryOtpStore.delete(key);
    }
  }
}, 60 * 1000);

// ---------- Send OTP ----------
async function sendOtp(req, res) {
  try {
    const { email, phone } = req.body;

    if (!email && !phone) {
      return res.status(400).json({ error: 'Please provide either an email or phone number.' });
    }

    const targetKey = String(email || phone).trim().toLowerCase();
    // Generate cryptographically secure 6-digit numeric OTP
    const code = crypto.randomInt(100000, 1000000).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

    // 1. Store in Upstash Redis (10m TTL)
    await safeSet(`otp:${targetKey}`, JSON.stringify({ code, attempts: 0 }), 600);
    // 2. Store in memory store
    inMemoryOtpStore.set(targetKey, { code, expiresAt, attempts: 0 });

    let emailSent = false;
    if (email) {
      emailSent = await sendOtpEmail(email.trim().toLowerCase(), code);
    }

    if (process.env.NODE_ENV !== 'production') {
      logger.info(`OTP generated for ${targetKey}: ${code} (Email sent: ${emailSent})`);
    } else {
      logger.info(`OTP generated for ${targetKey} (Email sent: ${emailSent})`);
    }

    const responsePayload = {
      success: true,
      message: email 
        ? `Verification code sent to ${email}. Valid for 10 minutes.`
        : `Verification code sent to ${phone}. Valid for 10 minutes.`,
      target: targetKey,
    };

    // Include devOtp in non-production for fast testing / development
    if (process.env.NODE_ENV !== 'production') {
      responsePayload.devOtp = code;
    }

    return res.status(200).json(responsePayload);
  } catch (error) {
    logger.error('sendOtp error:', error);
    return res.status(500).json({ error: 'Failed to send verification code. Please try again.' });
  }
}

// ---------- Verify OTP & Login/Register ----------
async function verifyOtp(req, res) {
  try {
    const { email, phone, code, name } = req.body;

    if (!code || (!email && !phone)) {
      return res.status(400).json({ error: 'Verification code and email or phone are required.' });
    }

    const targetKey = String(email || phone).trim().toLowerCase();
    const cleanCode = String(code).trim();

    // Check Redis & Memory
    let redisData = null;
    try {
      const raw = await safeGet(`otp:${targetKey}`);
      if (raw) {
        redisData = typeof raw === 'string' && raw.startsWith('{') ? JSON.parse(raw) : { code: String(raw) };
      }
    } catch {
      redisData = null;
    }

    const memRecord = inMemoryOtpStore.get(targetKey);
    const validMem = memRecord && memRecord.expiresAt > Date.now() && memRecord.code === cleanCode;
    const validRedis = redisData && String(redisData.code).trim() === cleanCode;

    if (!validRedis && !validMem) {
      // Increment attempt counter to prevent brute-forcing
      const currentAttempts = (memRecord?.attempts || redisData?.attempts || 0) + 1;
      if (currentAttempts >= 5) {
        await safeDel(`otp:${targetKey}`);
        inMemoryOtpStore.delete(targetKey);
        return res.status(429).json({ error: 'Too many failed verification attempts. Verification code invalidated. Please request a new code.' });
      }

      if (memRecord) {
        memRecord.attempts = currentAttempts;
        inMemoryOtpStore.set(targetKey, memRecord);
      }
      if (redisData) {
        redisData.attempts = currentAttempts;
        await safeSet(`otp:${targetKey}`, JSON.stringify(redisData), 600);
      }

      return res.status(400).json({ error: 'Invalid or expired verification code.' });
    }

    // Delete OTP once verified to prevent replay
    await safeDel(`otp:${targetKey}`);
    inMemoryOtpStore.delete(targetKey);

    // Find existing user by email or phone
    let user = null;
    if (email) {
      user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    }
    if (!user && phone) {
      user = await prisma.user.findFirst({ where: { phone: String(phone).trim() } });
    }

    if (!user) {
      // Auto-register new user via OTP
      const userEmail = email ? email.trim().toLowerCase() : `${String(phone).replace(/[^0-9]/g, '')}@travenic.local`;
      const displayName = name ? name.trim() : (email ? email.split('@')[0] : `Traveler ${String(phone).slice(-4)}`);

      user = await prisma.user.create({
        data: {
          fullName: displayName,
          email: userEmail,
          phone: phone ? String(phone).trim() : null,
          passwordHash: await bcrypt.hash(uuidv4(), 12),
          referralCode: makeReferralCode(displayName),
          isVerified: true,
          role: 'TRAVELER',
        },
      });
      logger.info(`New user auto-registered via OTP: ${user.email}`);
    } else if (!user.isVerified) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: { isVerified: true },
      });
    }

    const token = generateToken(user.id, user.role);
    setTokenCookie(res, token);

    logger.info(`User logged in via OTP: ${user.email}`);

    const isComplete = user.isProfileComplete || Boolean(user.age && user.city && user.country);

    return res.status(200).json({
      message: 'Verification successful.',
      user: {
        id: user.id,
        name: user.fullName,
        email: user.email,
        phone: user.phone,
        age: user.age,
        city: user.city,
        country: user.country,
        isProfileComplete: isComplete,
        role: user.role,
        avatarUrl: user.avatarUrl,
      },
      token,
    });
  } catch (error) {
    logger.error('verifyOtp error:', error);
    return res.status(500).json({ error: 'Verification failed. Please try again.' });
  }
}

module.exports = { register, login, logout, getMe, sendOtp, verifyOtp };
