const prisma = require('../config/database');
const logger = require('../utils/logger');
const bcrypt = require('bcrypt');

// ---------- Get Current User ----------
async function getMe(req, res) {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        age: true,
        city: true,
        country: true,
        isProfileComplete: true,
        role: true,
        plan: true,
        extraItinerarySlots: true,
        aiGenerationsCount: true,
        isVerified: true,
        avatarUrl: true,
        referralCode: true,
        dna: true,
        locationConsentGranted: true,
        locationConsentAt: true,
        locationConsentVersion: true,
        locationRevokedAt: true,
        TravelerDNAProfile: { where: { isCurrent: true } },
        createdAt: true,
      },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    // Lazily backfill referral codes for accounts created before referrals
    let referralCode = user.referralCode;
    if (!referralCode) {
      referralCode = `${(user.fullName || 'TRAV').replace(/[^a-zA-Z]/g, '').slice(0, 6).toUpperCase() || 'TRAV'}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
      await prisma.user.update({ where: { id: user.id }, data: { referralCode } })
        .catch(() => { referralCode = null; });
    }
    const referredCount = await prisma.user.count({ where: { referredBy: user.id } });

    const activeTripCount = await prisma.trip.count({
      where: { userId: req.user.userId, status: { not: 'COMPLETED' } }
    });

    // Tier snapshot so the frontend can render limits/paywalls
    let entitlements = null;
    try {
      entitlements = await require('../services/entitlement.service').getEntitlements(req.user.userId);
    } catch (err) {
      logger.warn('Failed to load entitlements for getMe:', err.message);
    }

    const isComplete = user.isProfileComplete || Boolean(user.age && user.city && user.country);

    return res.status(200).json({
      user: {
        id: user.id,
        name: user.fullName,
        email: user.email,
        phone: user.phone,
        age: user.age,
        city: user.city,
        country: user.country,
        isProfileComplete: isComplete,
        role: user.role,
        plan: user.plan,
        extraItinerarySlots: user.extraItinerarySlots || 0,
        activeTripCount,
        aiGenerationsCount: user.aiGenerationsCount,
        isVerified: user.isVerified,
        avatarUrl: user.avatarUrl,
        dietPreference: user.dna?.preferences?.diet || null,
        travelerDna: user.TravelerDNAProfile?.[0] || null,
        locationConsent: {
          granted: Boolean(user.locationConsentGranted),
          grantedAt: user.locationConsentAt,
          version: user.locationConsentVersion,
          revokedAt: user.locationRevokedAt,
        },
        createdAt: user.createdAt,
        referralCode,
        referredCount,
        entitlements,
      },
    });
  } catch (error) {
    logger.error('GetMe error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ---------- Update User Profile ----------
async function updateProfile(req, res) {
  try {
    const { fullName, name, phone, age, city, country, isProfileComplete, dietPreference } = req.body;
    const resolvedName = fullName !== undefined ? fullName : name;
    const parsedAge = age !== undefined && age !== null && age !== '' ? parseInt(age, 10) : undefined;

    const dataToUpdate = {};
    if (resolvedName !== undefined && resolvedName !== null) dataToUpdate.fullName = String(resolvedName).trim();
    if (phone !== undefined) dataToUpdate.phone = phone ? String(phone).trim() : null;
    if (parsedAge !== undefined) dataToUpdate.age = parsedAge;
    if (city !== undefined) dataToUpdate.city = city ? String(city).trim() : null;
    if (country !== undefined) dataToUpdate.country = country ? String(country).trim() : null;

    if (dietPreference !== undefined) {
      const existing = await prisma.user.findUnique({ where: { id: req.user.userId }, select: { dna: true } });
      const prevDna = existing?.dna && typeof existing.dna === 'object' ? existing.dna : {};
      const prevPrefs = prevDna.preferences && typeof prevDna.preferences === 'object' ? prevDna.preferences : {};
      const cleanDiet = dietPreference ? String(dietPreference).trim().toLowerCase().slice(0, 30) : null;
      dataToUpdate.dna = {
        ...prevDna,
        preferences: { ...prevPrefs, diet: cleanDiet },
      };
    }

    if (isProfileComplete === true || (parsedAge && city && country)) {
      dataToUpdate.isProfileComplete = true;
    }

    const updatedUser = await prisma.user.update({
      where: { id: req.user.userId },
      data: dataToUpdate,
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        age: true,
        city: true,
        country: true,
        isProfileComplete: true,
        role: true,
        plan: true,
        extraItinerarySlots: true,
        aiGenerationsCount: true,
        avatarUrl: true,
        TravelerDNAProfile: { where: { isCurrent: true } },
      },
    });

    return res.status(200).json({
      message: 'Profile updated successfully.',
      user: {
        id: updatedUser.id,
        name: updatedUser.fullName,
        email: updatedUser.email,
        phone: updatedUser.phone,
        age: updatedUser.age,
        city: updatedUser.city,
        country: updatedUser.country,
        isProfileComplete: updatedUser.isProfileComplete || Boolean(updatedUser.age && updatedUser.city && updatedUser.country),
        role: updatedUser.role,
        plan: updatedUser.plan,
        aiGenerationsCount: updatedUser.aiGenerationsCount,
        avatarUrl: updatedUser.avatarUrl,
      },
    });
  } catch (error) {
    logger.error('UpdateProfile error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ---------- Update Traveler DNA ----------
async function updateDNA(req, res) {
  try {
    const { pace, vibe } = req.body;

    // Simple logic to calculate an archetype based on pace and vibe
    let archetype = 'Explorer';
    if (vibe === 'Luxury & Wellness' && pace === 'Relaxed (1-2 spots/day)') archetype = 'Luxury Escapist';
    else if (vibe === 'Nature & Adventure' && pace === 'Packed (Maximize sightseeing)') archetype = 'Adventure Junkie';
    else if (vibe === 'Culture & History') archetype = 'Cultural Connoisseur';
    else if (pace === 'Relaxed (1-2 spots/day)') archetype = 'Chill Wanderer';

    const dnaData = { pace, vibe, archetype };

    const updatedUser = await prisma.user.update({
      where: { id: req.user.userId },
      data: { dna: dnaData },
      select: { dna: true }
    });

    return res.status(200).json({
      message: 'Traveler DNA updated successfully.',
      travelerDna: updatedUser.dna
    });
  } catch (error) {
    logger.error('UpdateDNA error:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

// ---------- Badges (computed live from activity data) ----------
async function getBadges(req, res) {
  try {
    const userId = req.user.userId;

    const [visits, completedTrips, reviews] = await Promise.all([
      prisma.spotVisit.findMany({ where: { userId }, select: { spotId: true } }),
      prisma.trip.count({ where: { userId, status: 'COMPLETED' } }),
      prisma.spotReview.count({ where: { userId } }),
    ]);

    const spotIds = [...new Set(visits.map(v => v.spotId))];
    const spots = spotIds.length
      ? await prisma.travelSpot.findMany({
        where: { id: { in: spotIds } },
        select: { type: true, destination: { select: { stateId: true } } },
      })
      : [];

    const typeCounts = {};
    const stateIds = new Set();
    for (const s of spots) {
      typeCounts[s.type] = (typeCounts[s.type] || 0) + 1;
      if (s.destination?.stateId) stateIds.add(s.destination.stateId);
    }

    const defs = [
      { id: 'first_steps', name: 'First Steps', icon: '\ud83e\udd7e', description: 'Visit your first spot', progress: spotIds.length, target: 1 },
      { id: 'explorer_10', name: 'Explorer', icon: '\ud83e\udded', description: 'Visit 10 spots', progress: spotIds.length, target: 10 },
      { id: 'waterfall_hunter', name: 'Waterfall Hunter', icon: '\ud83d\udca6', description: 'Visit 3 waterfalls', progress: typeCounts.waterfall || 0, target: 3 },
      { id: 'cave_explorer', name: 'Cave Explorer', icon: '\ud83d\udd66', description: 'Visit 2 caves', progress: typeCounts.cave || 0, target: 2 },
      { id: 'temple_trail', name: 'Temple Trail', icon: '\ud83d\uded5', description: 'Visit 3 temples', progress: typeCounts.temple || 0, target: 3 },
      { id: 'trek_master', name: 'Trek Master', icon: '\u26f0\ufe0f', description: 'Complete 2 treks', progress: typeCounts.trek || 0, target: 2 },
      { id: 'first_trip', name: 'Journey Complete', icon: '\ud83c\udfc1', description: 'Complete your first trip', progress: completedTrips, target: 1 },
      { id: 'trip_veteran', name: 'Trip Veteran', icon: '\ud83c\udf96\ufe0f', description: 'Complete 3 trips', progress: completedTrips, target: 3 },
      { id: 'state_collector', name: 'State Collector', icon: '\ud83d\uddfa\ufe0f', description: 'Explore 2 different states', progress: stateIds.size, target: 2 },
      { id: 'critic', name: 'Local Critic', icon: '\u2b50', description: 'Write 3 spot reviews', progress: reviews, target: 3 },
    ];

    const badges = defs.map(d => ({
      ...d,
      progress: Math.min(d.progress, d.target),
      earned: d.progress >= d.target,
    }));

    return res.json({ badges, earnedCount: badges.filter(b => b.earned).length });
  } catch (error) {
    logger.error('getBadges error:', error);
    return res.status(500).json({ error: 'Failed to load badges.' });
  }
}

// ---------- Delete User Account Completely from Database ----------
async function deleteAccount(req, res) {
  try {
    const userId = req.user?.userId || req.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, passwordHash: true, isGoogleUser: true, referralCode: true },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    // If confirmation password provided and account has a passwordHash, verify it
    if (req.body?.password && user.passwordHash) {
      const isMatch = await bcrypt.compare(req.body.password, user.passwordHash);
      if (!isMatch) {
        return res.status(400).json({ error: 'Incorrect password confirmation.' });
      }
    }

    logger.warn(`Permanently wiping user account and all data from database: ${user.email} (ID: ${userId})`);

    // Complete purge of user from database in safe transactional order
    await prisma.$transaction(async (tx) => {
      // 1. Delete notifications, live locations, and analytics events
      await tx.notification.deleteMany({ where: { userId } });
      await tx.tripLiveLocation.deleteMany({ where: { userId } });
      await tx.analyticsEvent.deleteMany({ where: { userId } });

      // 2. Delete spot reviews & spot visits
      await tx.spotReview.deleteMany({ where: { userId } });
      await tx.spotVisit.deleteMany({ where: { userId } });

      // 3. Delete AI generation logs & external bookings
      await tx.aIGenerationLog.deleteMany({ where: { userId } });
      await tx.externalBooking.deleteMany({ where: { userId } });

      // 4. Delete trip notes & expenses
      await tx.tripNote.deleteMany({ where: { userId } });
      await tx.expense.deleteMany({ where: { userId } });

      // 5. Delete trip memberships where user is member of other people's trips
      await tx.tripMember.deleteMany({ where: { userId } });

      // 6. Delete password reset tokens
      if (user.email) {
        await tx.passwordResetToken.deleteMany({ where: { email: user.email } });
      }

      // 7. Delete traveler DNA profiles and their answers
      const dnaProfiles = await tx.travelerDNAProfile.findMany({
        where: { userId },
        select: { id: true },
      });
      const profileIds = dnaProfiles.map(p => p.id);
      if (profileIds.length > 0) {
        await tx.travelerDNAAnswer.deleteMany({
          where: { profileId: { in: profileIds } },
        });
        await tx.travelerDNAProfile.deleteMany({ where: { userId } });
      }

      // 8. Delete Trip passes & payments (delete passes first due to payment relation)
      await tx.tripPass.deleteMany({ where: { userId } });
      await tx.payment.deleteMany({ where: { userId } });

      // 9. Delete Bookings (and any associated bills/items)
      const userBookings = await tx.booking.findMany({
        where: { userId },
        select: { id: true },
      });
      const bookingIds = userBookings.map(b => b.id);
      if (bookingIds.length > 0) {
        const bills = await tx.bill.findMany({
          where: { bookingId: { in: bookingIds } },
          select: { id: true },
        });
        const billIds = bills.map(b => b.id);
        if (billIds.length > 0) {
          await tx.billItem.deleteMany({ where: { billId: { in: billIds } } });
          await tx.bill.deleteMany({ where: { id: { in: billIds } } });
        }
        await tx.bookingStatusLog.deleteMany({ where: { bookingId: { in: bookingIds } } });
        await tx.booking.deleteMany({ where: { userId } });
      }

      // 10. Delete user's Trips and everything inside them (cascade removes days, slots, blocks, etc.)
      const userTrips = await tx.trip.findMany({
        where: { userId },
        select: { id: true },
      });
      for (const trip of userTrips) {
        await tx.trip.delete({ where: { id: trip.id } });
      }

      // 11. Clear referrer pointer for any users referred by this user
      if (user.referralCode) {
        await tx.user.updateMany({
          where: { referredBy: user.referralCode },
          data: { referredBy: null },
        });
      }

      // 12. Finally, delete the User record completely from database
      await tx.user.delete({ where: { id: userId } });
    });

    res.clearCookie('token');

    logger.info(`User successfully deleted from database: ${user.email} (ID: ${userId})`);

    return res.status(200).json({
      success: true,
      message: 'Your account and all associated data have been permanently deleted from Travenic.',
    });
  } catch (error) {
    logger.error('DeleteAccount error:', error);
    return res.status(500).json({ error: 'Failed to delete account. Please try again or contact support.' });
  }
}

module.exports = { getMe, updateProfile, updateDNA, getBadges, deleteAccount };
