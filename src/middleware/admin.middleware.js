const logger = require('../utils/logger');

function adminMiddleware(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  if (req.user.role !== 'ADMIN') {
    logger.warn(`Non-admin access attempt by user: ${req.user.userId}`);
    return res.status(403).json({ error: 'Access denied. Admin privileges required.' });
  }

  next();
}

module.exports = adminMiddleware;
