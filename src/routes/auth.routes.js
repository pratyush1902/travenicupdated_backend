const express = require('express');
const router = express.Router();
const { register, login, logout, getMe, sendOtp, verifyOtp } = require('../controllers/auth.controller');
const { googleAuth } = require('../controllers/google-auth.controller');
const authMiddleware = require('../middleware/auth.middleware');

const {
  authLoginLimiter,
  authLoginEmailLimiter,
  authRegisterLimiter,
  otpSendLimiter,
  otpVerifyLimiter,
} = require('../middleware/rateLimit.middleware');

// POST /auth/register
router.post('/register', authRegisterLimiter, register);

// POST /auth/login
router.post('/login', authLoginLimiter, authLoginEmailLimiter, login);

// POST /auth/send-otp
router.post('/send-otp', otpSendLimiter, sendOtp);

// POST /auth/verify-otp
router.post('/verify-otp', otpVerifyLimiter, verifyOtp);

// POST /auth/google
router.post('/google', authLoginLimiter, googleAuth);

// POST /auth/logout
router.post('/logout', logout);

// GET /auth/me
router.get('/me', authMiddleware, getMe);

module.exports = router;
