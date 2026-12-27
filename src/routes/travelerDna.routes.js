const express = require('express');
const router = express.Router();

const verifyToken = require('../middleware/auth.middleware');
const isAdmin = require('../middleware/admin.middleware');
const dnaController = require('../controllers/travelerDna.controller');

// User routes
router.get('/quiz', verifyToken, dnaController.getQuiz);
router.post('/complete', verifyToken, dnaController.completeQuiz);
router.get('/me', verifyToken, dnaController.getMyProfile);
router.get('/history', verifyToken, dnaController.getHistory);

// Admin routes
router.get('/admin/analytics', verifyToken, isAdmin, dnaController.getAnalytics);
router.get('/admin/users/:userId', verifyToken, isAdmin, dnaController.getUserDna);

module.exports = router;
