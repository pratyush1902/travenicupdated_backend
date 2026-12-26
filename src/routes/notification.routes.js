const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const { listNotifications, markRead, markAllRead, testRun } = require('../controllers/notification.controller');
const { registerPushToken, unregisterPushToken } = require('../controllers/pushToken.controller');

router.use(authMiddleware);

router.get('/', listNotifications);
router.patch('/:id/read', markRead);
router.post('/read-all', markAllRead);
router.post('/vtm/test-run', testRun);
router.post('/push-token', registerPushToken);
router.delete('/push-token', unregisterPushToken);
router.post('/push-token/remove', unregisterPushToken);

module.exports = router;
