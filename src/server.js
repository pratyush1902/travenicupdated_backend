const path = require('path');
const envPath = process.env.ENV_FILE
  ? path.resolve(process.cwd(), process.env.ENV_FILE)
  : path.resolve(process.cwd(), '.env');
require('dotenv').config({ path: envPath });

// Refuse to boot a tunnel/test server instance if connected to travenic_db
function getSafeDbName(dbUrl) {
  try {
    return new URL(dbUrl).pathname.replace(/^\/+/, '') || 'unknown';
  } catch {
    return 'unknown';
  }
}

const activeDbName = getSafeDbName(process.env.DATABASE_URL);
if ((process.env.VTM_TEST_TUNNEL === 'true' || process.env.ENV_FILE === '.env.test') && activeDbName === 'travenic_db') {
  console.error('FATAL STARTUP ERROR: Tunnel/test server must NEVER connect to travenic_db. Point DATABASE_URL to travenic_test.');
  process.exit(1);
}

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const logger = require('./utils/logger');
const prisma = require('./config/database');
const { getRedisClient, disconnectRedis } = require('./config/redis');
const syncAdminAccount = require('./utils/adminSync');
const { initNotificationScheduler } = require('./services/notification.scheduler');
const { syncExpiredTrips } = require('./utils/tripLifecycle');
const { assertSafeDemoMode } = require('./config/vtmLive.config');

// Refuse to boot in production when DEMO_MODE=true
try {
  assertSafeDemoMode();
} catch (err) {
  logger.error(err.message);
  process.exit(1);
}

// Sync admin account on startup (skipped for isolated tunnel test DB)
if (process.env.VTM_TEST_TUNNEL !== 'true') {
  syncAdminAccount();
}

// Auto-complete any ONGOING trips whose end date has already passed
syncExpiredTrips();

// Initialize Redis (non-blocking, AI works without it)
getRedisClient();

// Initialize Notification Scheduler
initNotificationScheduler();

// Security assertions on startup
if (process.env.NODE_ENV === 'production') {
  const insecureSecrets = [
    'travenic_jwt_secret_dev_key_change_in_production_2026',
    'change_in_production',
    'secret',
    'default'
  ];
  if (!process.env.JWT_SECRET || insecureSecrets.some(s => (process.env.JWT_SECRET || '').includes(s))) {
    logger.error('🚨 CRITICAL SECURITY ALERT: Running in production with a default or insecure JWT_SECRET! Replace JWT_SECRET immediately.');
  }
  if (process.env.ADMIN_PASSWORD === 'admin123') {
    logger.warn('⚠️ SECURITY WARNING: ADMIN_PASSWORD is set to default "admin123". Change this before exposing to public traffic!');
  }
}

// Route imports
const authRoutes = require('./routes/auth.routes');
const userRoutes = require('./routes/user.routes');
const travelRoutes = require('./routes/travel.routes');
const adminRoutes = require('./routes/admin.routes');
const tripRoutes = require('./routes/trip.routes');
const itineraryRoutes = require('./routes/itinerary.routes');
const bookingRoutes = require('./routes/booking.routes');
const adminBookingRoutes = require('./routes/admin.booking.routes');
const billingRoutes = require('./routes/billing.routes');
const paymentRoutes = require('./routes/payment.routes');
const travelerDnaRoutes = require('./routes/travelerDna.routes');
const aiRoutes = require('./routes/ai.routes');
const subscriptionRoutes = require('./routes/subscription.routes');
const featuresRoutes = require('./routes/features.routes');
const expenseRoutes = require('./routes/expense.routes');
const marketplaceRoutes = require('./routes/marketplace.routes');
const exclusiveRoutes = require('./routes/exclusive.routes');
const bookingImportRoutes = require('./routes/booking-import.routes');
const notificationRoutes = require('./routes/notification.routes');
const vtmRoutes = require('./routes/vtm.routes');
const cartRoutes = require('./routes/cart.routes');


const app = express();
const PORT = process.env.PORT || 5000;
app.set('trust proxy', 1);

// --------------- Security & Middleware ---------------
app.disable('x-powered-by');

// Explicit origin whitelist
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim())
  : [
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:8081',
      'http://127.0.0.1:3000',
      'http://127.0.0.1:3001',
      'http://127.0.0.1:8081',
    ];

const corsOptions = {
  origin: (origin, callback) => {
    // Allow non-browser requests (mobile native apps, curl, server-to-server) where origin is undefined
    if (!origin) return callback(null, true);

    // In development, allow local network IPs (e.g. 192.168.x.x)
    if (process.env.NODE_ENV !== 'production') {
      if (/^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }
    }

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    logger.warn(`Blocked unauthorized CORS request from origin: ${origin}`);
    return callback(new Error('CORS policy violation: Unauthorized origin'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'ngrok-skip-browser-warning'],
};

app.use(cors(corsOptions));

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(cookieParser());

// Request logging middleware
app.use((req, _res, next) => {
  logger.info(`${req.method} ${req.url}`);
  next();
});

// Root endpoint
app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    name: 'Travenic API Server',
    version: '1.0.0',
    health: '/api/health'
  });
});

const apiRouter = express.Router();

// Health check
apiRouter.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({ status: 'ok', database: 'connected' });
  } catch (error) {
    logger.error('Health check failed:', error);
    res.status(500).json({ status: 'error', database: 'disconnected', message: error.message });
  }
});

// Auth & User routes
apiRouter.use('/auth', authRoutes);
apiRouter.use('/users', userRoutes);

// Travel data routes (public)
apiRouter.use('/', travelRoutes);

// Admin routes (protected)
apiRouter.use('/admin', adminRoutes);

// Trip routes (protected)
apiRouter.use('/trips', tripRoutes);
apiRouter.use('/exclusive', exclusiveRoutes);
apiRouter.use('/trips/:tripId/bookings', bookingImportRoutes);
apiRouter.use('/', itineraryRoutes);

// Booking & Marketplace routes (open to all tiers including Free)
apiRouter.use('/bookings', bookingRoutes);
apiRouter.use('/cart', cartRoutes);
apiRouter.use('/marketplace', marketplaceRoutes);
apiRouter.use('/admin/bookings', adminBookingRoutes);
apiRouter.use('/', billingRoutes);
apiRouter.use('/payments', paymentRoutes);
apiRouter.use('/traveler-dna', travelerDnaRoutes);
apiRouter.use('/ai', aiRoutes);
apiRouter.use('/subscription', subscriptionRoutes);
apiRouter.use('/notifications', notificationRoutes);
apiRouter.use('/vtm', vtmRoutes);

// Feature routes (stats, checklist, notes, share, explore, etc.)
apiRouter.use('/', featuresRoutes);
apiRouter.use('/', expenseRoutes);



// Register the API router (/api/v1 must precede /api so Express router does not greedily consume /api/v1/...)
app.use('/api/v1', apiRouter);
app.use('/api', apiRouter);

// Global error handling middleware - prevents stack leaks & catches malformed JSON
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Malformed JSON payload.' });
  }

  logger.error('Unhandled server error:', {
    message: err.message,
    url: req.originalUrl,
    method: req.method,
  });

  return res.status(err.status || 500).json({
    error: process.env.NODE_ENV === 'production' ? 'Internal server error.' : (err.message || 'Internal server error.'),
  });
});

// --------------- Graceful Shutdown ---------------
process.on('SIGINT', async () => {
  logger.info('Shutting down gracefully...');
  await disconnectRedis();
  await prisma.$disconnect();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Shutting down gracefully...');
  await disconnectRedis();
  await prisma.$disconnect();
  process.exit(0);
});

// --------------- Start Server ---------------
const server = app.listen(PORT, () => {
  logger.info(`🚀 Travenic server running on http://localhost:${PORT} (db=${activeDbName})`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    logger.error(`❌ Port ${PORT} is already in use. Please stop the other process or change PORT in .env`);
    process.exit(1);
  } else {
    logger.error('Server error:', err);
    process.exit(1);
  }
});

module.exports = app;
