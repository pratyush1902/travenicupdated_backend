const express = require('express');
const router = express.Router();
const { getMe, updateProfile } = require('../controllers/user.controller');
const authMiddleware = require('../middleware/auth.middleware');

// GET /users/me  (protected)
router.get('/me', authMiddleware, getMe);

// PATCH /users/profile (protected)
router.patch('/profile', authMiddleware, updateProfile);

module.exports = router;
