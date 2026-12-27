const express = require('express');
const router = express.Router();
const { getMe, updateProfile, updateDNA, getBadges, deleteAccount } = require('../controllers/user.controller');
const authMiddleware = require('../middleware/auth.middleware');

// GET /users/me  (protected)
router.get('/me', authMiddleware, getMe);

router.get('/badges', authMiddleware, getBadges);

// PATCH and PUT /users/profile (protected)
router.patch('/profile', authMiddleware, updateProfile);
router.put('/profile', authMiddleware, updateProfile);

// DELETE /users/account (also aliases /profile and /me) (protected)
router.delete('/account', authMiddleware, deleteAccount);
router.delete('/profile', authMiddleware, deleteAccount);
router.delete('/me', authMiddleware, deleteAccount);

// POST /users/dna (protected)
router.post('/dna', authMiddleware, updateDNA);

module.exports = router;
