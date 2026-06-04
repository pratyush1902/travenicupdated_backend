require('dotenv').config();

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const logger = require('./utils/logger');
const prisma = require('./config/database');
const { getRedisClient, disconnectRedis } = require('./config/redis');
const syncAdminAccount = require('./utils/adminSync');
const { initNotificationScheduler } = require('./services/notification.scheduler');

// Sync admin account on startup
syncAdminAccount();

// Initialize Redis (non-blocking, AI works without it)
getRedisClient();

// Initialize Notification Scheduler
initNotificationScheduler();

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
const aiRoutes = require('./routes/ai.routes');
const subscriptionRoutes = require('./routes/subscription.routes');
const featuresRoutes = require('./routes/features.routes');
const expenseRoutes = require('./routes/expense.routes');
const cartRoutes = require('./routes/cart.routes');
const circuitRoutes = require('./routes/circuit.routes');

const app = express();
const PORT = process.env.PORT || 5000;

// --------------- Middleware ---------------
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Request logging middleware
app.use((req, _res, next) => {
  logger.info(`${req.method} ${req.url}`);
  next();
});

// --------------- Routes ---------------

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
apiRouter.use('/circuits', circuitRoutes);

// Admin routes (protected)
apiRouter.use('/admin', adminRoutes);

// Trip routes (protected)
apiRouter.use('/trips', tripRoutes);
apiRouter.use('/', itineraryRoutes);

// Booking routes
apiRouter.use('/bookings', bookingRoutes);
apiRouter.use('/admin/bookings', adminBookingRoutes);
apiRouter.use('/', billingRoutes);
apiRouter.use('/payments', paymentRoutes);
apiRouter.use('/ai', aiRoutes);
apiRouter.use('/subscription', subscriptionRoutes);

// Feature routes (stats, checklist, notes, share, explore, etc.)
apiRouter.use('/', featuresRoutes);
apiRouter.use('/', expenseRoutes);
apiRouter.use('/cart', cartRoutes);

// Register the API router
app.use('/api', apiRouter);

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
  logger.info(`🚀 Travenic server running on http://localhost:${PORT}`);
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
 
