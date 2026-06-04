const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');
const logger = require('../utils/logger');
const crypto = require('crypto');
const { sendVerificationEmail } = require('../utils/email');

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
async function register(req, res) {
  try {
    const { name, email, phone, password } = req.body;

    // Validate required fields
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email, and password are required.' });
    }

    // Check if user exists
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      if (existingUser.isVerified) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      
      // If unverified, we'll effectively "restart" the verification process
      // Delete existing tokens for this email first
      await prisma.emailVerificationToken.deleteMany({ where: { email } });
      
      // Update name/phone/password if they changed
      const passwordHash = await bcrypt.hash(password, 12);
      await prisma.user.update({
        where: { email },
        data: { fullName: name, phone: phone || null, passwordHash }
      });
      
      // Fall through to token generation below
    } else {
      // Hash password
      const passwordHash = await bcrypt.hash(password, 12);

      // Create user
      await prisma.user.create({
        data: {
          fullName: name,
          email,
          phone: phone || null,
          passwordHash,
          isVerified: false,
        },
      });
    }

    // Generate verification token
    const tokenValue = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    await prisma.emailVerificationToken.create({
      data: {
        email,
        token: tokenValue,
        expiresAt,
      },
    });

    // Send verification email
    const verificationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/verify-email?token=${tokenValue}`;
    sendVerificationEmail(email, verificationUrl).catch(err => {
      logger.error(`Deferred verification email failed for ${email}:`, err);
    });

    logger.info(`Verification email sent (initial/retry): ${email}`);

    return res.status(201).json({
      message: 'Registration successful. Please check your email to verify your account.',
      email: email
    });
  } catch (error) {
    logger.error('Register error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ---------- Resend Verification ----------
async function resendVerification(req, res) {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Email is required.' });
    }

    // Find user
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return res.status(404).json({ error: 'No account found with this email.' });
    }

    if (user.isVerified) {
      return res.status(400).json({ error: 'This email is already verified.' });
    }

    // Delete existing tokens
    await prisma.emailVerificationToken.deleteMany({ where: { email } });

    // Generate new token
    const tokenValue = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    await prisma.emailVerificationToken.create({
      data: {
        email,
        token: tokenValue,
        expiresAt,
      },
    });

    // Send email
    const verificationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/verify-email?token=${tokenValue}`;
    await sendVerificationEmail(email, verificationUrl);

    logger.info(`Verification email resent to: ${email}`);

    return res.status(200).json({ message: 'Verification email has been resent.' });
  } catch (error) {
    logger.error('resendVerification error:', error);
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

    // Find user
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    // Verify password
    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    // Check if verified
    if (!user.isVerified) {
      return res.status(403).json({ 
        error: 'Please verify your email address before logging in.',
        unverified: true,
        email: user.email
      });
    }

    // Generate token & set cookie
    const token = generateToken(user.id, user.role);
    setTokenCookie(res, token);

    logger.info(`User logged in: ${user.email}`);

    return res.status(200).json({
      message: 'Login successful.',
      user: {
        id: user.id,
        name: user.fullName,
        email: user.email,
        phone: user.phone,
        role: user.role,
      },
      token,
    });
  } catch (error) {
    logger.error('Login error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ---------- Logout ----------
async function logout(_req, res) {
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
        role: true,
        avatarUrl: true,
        createdAt: true,
      },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    return res.status(200).json({
      user: {
        id: user.id,
        name: user.fullName,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatarUrl: user.avatarUrl,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    logger.error('getMe error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ---------- Verify Email ----------
async function verifyEmail(req, res) {
  try {
    const { token } = req.body;

    if (!token) {
      return res.status(400).json({ error: 'Verification token is required.' });
    }

    // Find token
    const verificationToken = await prisma.emailVerificationToken.findUnique({
      where: { token },
    });

    if (!verificationToken) {
      return res.status(400).json({ error: 'Invalid or expired verification token.' });
    }

    // Check expiry
    if (new Date() > verificationToken.expiresAt) {
      await prisma.emailVerificationToken.delete({ where: { token } });
      return res.status(400).json({ error: 'Verification token has expired.' });
    }

    // Update user
    await prisma.user.update({
      where: { email: verificationToken.email },
      data: { isVerified: true },
    });

    // Delete token
    await prisma.emailVerificationToken.delete({ where: { token } });

    logger.info(`Email verified for: ${verificationToken.email}`);

    return res.status(200).json({ message: 'Email verified successfully. You can now log in.' });
  } catch (error) {
    logger.error('verifyEmail error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = { register, login, logout, getMe, verifyEmail, resendVerification };

