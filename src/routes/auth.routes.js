const express = require('express');
const router = express.Router();
const { register, login, logout, getMe, verifyEmail, resendVerification } = require('../controllers/auth.controller');
const { googleAuth } = require('../controllers/google-auth.controller');
const authMiddleware = require('../middleware/auth.middleware');

// POST /auth/register
router.post('/register', register);

// POST /auth/login
router.post('/login', login);

// POST /auth/verify-email
router.post('/verify-email', verifyEmail);

// POST /auth/resend-verification
router.post('/resend-verification', resendVerification);

// POST /auth/google
router.post('/google', googleAuth);

// POST /auth/logout
router.post('/logout', logout);

// GET /auth/me
router.get('/me', authMiddleware, getMe);

module.exports = router;
