const prisma = require('../config/database');
const bcrypt = require('bcrypt');
const logger = require('./logger');

async function syncAdminAccount() {
  try {
    const adminEmail = process.env.ADMIN_EMAIL;
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (!adminEmail || !adminPassword) {
      logger.warn('ADMIN_EMAIL or ADMIN_PASSWORD not set in environment. Skipping admin sync.');
      return;
    }

    const passwordHash = await bcrypt.hash(adminPassword, 12);

    const admin = await prisma.user.upsert({
      where: { email: adminEmail },
      update: {
        passwordHash: passwordHash,
        role: 'ADMIN',
        plan: 'PRO'
      },
      create: {
        fullName: 'System Administrator',
        email: adminEmail,
        passwordHash: passwordHash,
        role: 'ADMIN',
        plan: 'PRO',
        isVerified: true
      }
    });

    logger.info(`✅ Admin account synchronized: ${admin.email}`);
  } catch (error) {
    logger.error('❌ Error synchronizing admin account:', error);
  }
}

module.exports = syncAdminAccount;
