const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');

function authMiddleware(req, res, next) {
  const JWT_SECRET = process.env.JWT_SECRET;
  try {
    // Check for token in: 1) Authorization header, 2) cookies, 3) query param (for SSE)
    let token = null;
    let source = 'none';

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
      source = 'header';
    } else if (req.cookies?.token) {
      token = req.cookies.token;
      source = 'cookie';
    } else if (req.query?.token) {
      token = req.query.token;
      source = 'query';
    }

    if (!token) {
      logger.error(`Auth failed: No token found. URL: ${req.url}, QueryToken: ${!!req.query?.token}`);
      return res.status(401).json({ error: 'Authentication required. Please log in.' });
    }

    logger.info(`Auth success for token from ${source}`);

    // Verify token
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded; // { userId, role, iat, exp }
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired. Please log in again.' });
    }
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({ error: 'Invalid token. Please log in again.' });
    }
    logger.error('Auth middleware error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

module.exports = authMiddleware;
