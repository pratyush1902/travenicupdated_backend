const { OAuth2Client } = require('google-auth-library');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');
const logger = require('../utils/logger');
const { v4: uuidv4 } = require('uuid');
const { getUserEntitlementSummary } = require('../services/entitlement.service');

const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days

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

const axios = require('axios');

/**
 * POST /auth/google
 * Receive idToken or accessToken, verify with Google, and login/register user
 */
async function googleAuth(req, res) {
  try {
    const { idToken, accessToken, devBypassEmail, devName } = req.body;

    let googleId, email, name, picture;

    // Allow dev bypass during local testing / Expo development
    if (process.env.NODE_ENV !== 'production' && devBypassEmail) {
      email = String(devBypassEmail).trim().toLowerCase();
      googleId = `dev_google_${Buffer.from(email).toString('hex').slice(0, 16)}`;
      name = devName || email.split('@')[0] || 'Google Traveler';
      picture = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=256&q=80';
      logger.info(`⚡ [DEV ONLY] Google Auth test bypass for: ${email}`);
    } else {
      if (!idToken && !accessToken) {
        return res.status(400).json({ error: 'Google ID Token or Access Token is required.' });
      }

      if (idToken) {
        try {
          const audiences = [
            process.env.GOOGLE_CLIENT_ID,
            process.env.GOOGLE_IOS_CLIENT_ID,
            process.env.GOOGLE_ANDROID_CLIENT_ID,
          ].filter(Boolean);

          const ticket = await client.verifyIdToken({
            idToken,
            audience: audiences.length > 1 ? audiences : process.env.GOOGLE_CLIENT_ID,
          });
          const payload = ticket.getPayload();
          googleId = payload.sub;
          email = payload.email;
          name = payload.name;
          picture = payload.picture;
        } catch (verifyErr) {
          // Fallback: verify directly with Google tokeninfo endpoint
          logger.warn('Google verifyIdToken audience check failed, trying tokeninfo endpoint:', verifyErr.message);
          const tokenInfoRes = await axios.get(`https://oauth2.googleapis.com/tokeninfo?id_token=${idToken}`);
          googleId = tokenInfoRes.data.sub;
          email = tokenInfoRes.data.email;
          name = tokenInfoRes.data.name || tokenInfoRes.data.email?.split('@')[0];
          picture = tokenInfoRes.data.picture;
        }
      } else if (accessToken) {
        // Retrieve user info with Access Token
        const userInfoRes = await axios.get('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        googleId = userInfoRes.data.sub;
        email = userInfoRes.data.email;
        name = userInfoRes.data.name || userInfoRes.data.email?.split('@')[0];
        picture = userInfoRes.data.picture;
      }
    }

    if (!email) {
      return res.status(400).json({ error: 'Could not obtain email address from Google account.' });
    }

    // 1. Try to find user by googleId
    let user = googleId ? await prisma.user.findUnique({ where: { googleId } }) : null;

    // 2. If not found by googleId, try to find by email
    if (!user) {
      user = await prisma.user.findUnique({ where: { email } });
      
      if (user) {
        // Link Google account to existing email user
        user = await prisma.user.update({
          where: { email },
          data: { 
            googleId: googleId || user.googleId,
            isGoogleUser: true,
            isVerified: true,
            avatarUrl: user.avatarUrl || picture 
          }
        });
      }
    }

    // 3. If still not found, create new user
    if (!user) {
      const baseName = name || email.split('@')[0] || 'Traveler';
      const refBase = String(baseName).replace(/[^a-zA-Z]/g, '').slice(0, 6).toUpperCase() || 'TRAV';
      const referralCode = `${refBase}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

      user = await prisma.user.create({
        data: {
          fullName: baseName,
          email,
          googleId,
          isGoogleUser: true,
          isVerified: true,
          avatarUrl: picture,
          referralCode,
          passwordHash: await require('bcrypt').hash(uuidv4(), 12), // Placeholder password
          role: 'TRAVELER',
        }
      });
      logger.info(`New user registered via Google: ${user.email}`);
    }

    // Generate token & set cookie
    const token = generateToken(user.id, user.role);
    setTokenCookie(res, token);

    const isComplete = user.isProfileComplete || Boolean(user.age && user.city && user.country);
    const entitlementSummary = await getUserEntitlementSummary(user.id).catch(() => ({}));

    return res.status(200).json({
      message: 'Google login successful.',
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
    logger.error('Google Auth error:', error);
    return res.status(500).json({ error: error.response?.data?.error_description || error.message || 'Google authentication failed.' });
  }
}

module.exports = { googleAuth };
