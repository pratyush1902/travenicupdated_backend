const { OAuth2Client } = require('google-auth-library');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');
const logger = require('../utils/logger');
const { v4: uuidv4 } = require('uuid');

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

/**
 * POST /auth/google
 * Receive idToken, verify with Google, and login/register user
 */
async function googleAuth(req, res) {
  try {
    const { idToken } = req.body;

    if (!idToken) {
      return res.status(400).json({ error: 'Google ID Token is required.' });
    }

    // Verify the token
    const ticket = await client.verifyIdToken({
      idToken,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();
    const { sub: googleId, email, name, picture } = payload;

    // 1. Try to find user by googleId
    let user = await prisma.user.findUnique({ where: { googleId } });

    // 2. If not found by googleId, try to find by email
    if (!user) {
      user = await prisma.user.findUnique({ where: { email } });
      
      if (user) {
        // Link Google account to existing email user
        user = await prisma.user.update({
          where: { email },
          data: { 
            googleId,
            isGoogleUser: true,
            avatarUrl: user.avatarUrl || picture 
          }
        });
      }
    }

    // 3. If still not found, create new user
    if (!user) {
      user = await prisma.user.create({
        data: {
          fullName: name,
          email,
          googleId,
          isGoogleUser: true,
          avatarUrl: picture,
          passwordHash: await require('bcrypt').hash(uuidv4(), 12), // Placeholder password
          role: 'TRAVELER',
          isVerified: true,
        }
      });
      logger.info(`New user registered via Google: ${user.email}`);
    }

    // Generate token & set cookie
    const token = generateToken(user.id, user.role);
    setTokenCookie(res, token);

    return res.status(200).json({
      message: 'Google login successful.',
      user: {
        id: user.id,
        name: user.fullName,
        email: user.email,
        role: user.role,
        avatarUrl: user.avatarUrl,
      },
      token,
    });

  } catch (error) {
    logger.error('Google Auth error:', error);
    return res.status(500).json({ error: 'Google authentication failed.' });
  }
}

module.exports = { googleAuth };
