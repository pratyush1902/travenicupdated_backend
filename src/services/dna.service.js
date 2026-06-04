const prisma = require('../config/database');
const logger = require('../utils/logger');

/**
 * Safely extracts tags array from a travel spot.
 */
function extractTags(spot) {
  if (!spot || !spot.tags) return [];
  try {
    if (Array.isArray(spot.tags)) return spot.tags;
    if (typeof spot.tags === 'string') return JSON.parse(spot.tags);
  } catch (e) {
    logger.error('Error parsing spot tags:', e);
  }
  return [];
}

/**
 * Helper to generate copywriting templates for marketing campaigns.
 */
function generateCampaignPresets(fullName, dominantStyle, budgetTier, topTags, topDrop) {
  const firstName = fullName ? fullName.split(' ')[0] : 'Traveler';
  const tagNames = topTags.slice(0, 2).map(t => t.tag);
  const mainTag = tagNames[0] || 'adventure';
  const secondTag = tagNames[1] || 'culture';
  const destinationName = topDrop ? topDrop.destinationName : 'Goa';

  return [
    {
      id: 'email_personalized_drop',
      campaignName: `Next Destination Drop: ${destinationName}`,
      channel: 'Email Campaign',
      subject: `We found your next escape: ${destinationName} 🌟`,
      body: `Hi ${firstName},\n\nBased on your previous journeys, we ran our Traveler DNA algorithm and found a perfect match. You love exploring at a ${dominantStyle.toLowerCase()} pace, and we think ${destinationName} matches your preference for ${mainTag} and ${secondTag} perfectly.\n\nWe've crafted a custom itinerary that fits right into your ${budgetTier.toLowerCase()} travel profile. No compromises, just pure experience.\n\nReady to drop in?\n\nBest,\nThe Travenic Team`,
      cta: `Explore ${destinationName} Deals`
    },
    {
      id: 'push_interest_nudge',
      campaignName: `${mainTag.toUpperCase()} Style Alert`,
      channel: 'Push Notification',
      subject: `Handcrafted for your style: ${mainTag} escapes 🍃`,
      body: `Hey ${firstName}! We've mapped new spots matching your traveler DNA. Explore the best of ${mainTag} and ${secondTag} in curated itineraries.`,
      cta: 'View Personalized Spots'
    },
    {
      id: 'sms_exclusive_offer',
      campaignName: `${budgetTier} Deal Voucher`,
      channel: 'SMS / WhatsApp',
      subject: `Exclusive Travenic Deal`,
      body: `Hey ${firstName}, exclusive ${budgetTier.toLowerCase()}-friendly spots are trending in ${destinationName}! Get 15% off activities matching your Traveler DNA today. Code: MYDNA15. Reply STOP to opt-out.`,
      cta: 'Book Now'
    }
  ];
}

/**
 * Recalculate a user's Traveler DNA analytics profile.
 * Saves the result to the user database row and returns it.
 */
async function recalculateTravelerDNA(userId) {
  try {
    logger.info(`Recalculating Traveler DNA for user ${userId}`);

    // Fetch user with trips, bookings, and visits
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        trips: {
          include: {
            destination: {
              include: { state: true }
            },
            tripDays: {
              include: {
                itineraryItems: {
                  include: {
                    travelSpot: true,
                    activity: true
                  }
                }
              }
            }
          }
        },
        spotVisits: true,
        bookings: {
          include: {
            activity: {
              include: {
                travelSpot: true
              }
            }
          }
        }
      }
    });

    if (!user) {
      throw new Error(`User not found: ${userId}`);
    }

    // --- 1. Aggregating Travel Style ---
    const styleCounts = {};
    let totalStyleEntries = 0;

    user.trips.forEach(trip => {
      if (trip.travelStyle) {
        styleCounts[trip.travelStyle] = (styleCounts[trip.travelStyle] || 0) + 1;
        totalStyleEntries++;
      }
      if (trip.travelType) {
        styleCounts[trip.travelType] = (styleCounts[trip.travelType] || 0) + 1;
        totalStyleEntries++;
      }
    });

    const styleDistribution = {};
    let dominantStyle = 'Balanced';
    let maxStyleCount = 0;

    if (totalStyleEntries > 0) {
      for (const style in styleCounts) {
        const percentage = Math.round((styleCounts[style] / totalStyleEntries) * 100);
        styleDistribution[style] = percentage;
        if (styleCounts[style] > maxStyleCount) {
          maxStyleCount = styleCounts[style];
          dominantStyle = style;
        }
      }
    } else {
      styleDistribution['Balanced'] = 100;
    }

    // --- 2. Aggregating Budget Level ---
    const budgets = user.trips
      .map(t => t.totalBudget)
      .filter(b => b !== null && b > 0);
    
    const averageBudget = budgets.length > 0
      ? Math.round(budgets.reduce((sum, b) => sum + b, 0) / budgets.length)
      : 0;

    let budgetTier = 'MID-RANGE';
    if (averageBudget > 0) {
      if (averageBudget < 15000) budgetTier = 'BUDGET';
      else if (averageBudget < 40000) budgetTier = 'MID-RANGE';
      else budgetTier = 'LUXURY';
    }

    // --- 3. Aggregating Travel Pace & Walking metrics ---
    let totalTripDays = 0;
    let totalItineraryItems = 0;
    let totalWalkingMinutes = 0;
    let spotCount = 0;
    const visitedSpotIds = new Set(user.spotVisits.map(v => v.spotId));

    user.trips.forEach(trip => {
      totalTripDays += trip.tripDays.length;
      trip.tripDays.forEach(day => {
        totalItineraryItems += day.itineraryItems.length;
        day.itineraryItems.forEach(item => {
          if (item.travelSpot) {
            totalWalkingMinutes += item.travelSpot.walkingRequiredMinutes || 0;
            spotCount++;
            visitedSpotIds.add(item.travelSpot.id);
          }
        });
      });
    });

    // Add spots from bookings
    user.bookings.forEach(booking => {
      if (booking.activity && booking.activity.travelSpot) {
        visitedSpotIds.add(booking.activity.travelSpot.id);
      }
    });

    // Fetch details of visited spots to get tags and walking metrics
    const uniqueVisitedSpotIds = Array.from(visitedSpotIds);
    const visitedSpots = uniqueVisitedSpotIds.length > 0
      ? await prisma.travelSpot.findMany({ where: { id: { in: uniqueVisitedSpotIds } } })
      : [];

    visitedSpots.forEach(spot => {
      totalWalkingMinutes += spot.walkingRequiredMinutes || 0;
      spotCount++;
    });

    const avgSpotsPerDay = totalTripDays > 0 ? totalItineraryItems / totalTripDays : 0;
    let pace = 'Moderate';
    if (avgSpotsPerDay > 0) {
      if (avgSpotsPerDay >= 4) pace = 'Fast';
      else if (avgSpotsPerDay <= 1.5) pace = 'Slow';
      else pace = 'Moderate';
    } else if (totalWalkingMinutes > 0) {
      const avgWalk = totalWalkingMinutes / (spotCount || 1);
      if (avgWalk > 30) pace = 'Fast';
      else if (avgWalk < 10) pace = 'Slow';
      else pace = 'Moderate';
    }

    // --- 4. Interest Tags Aggregation & Scoring ---
    const tagCounts = {};
    let totalTagsCount = 0;

    visitedSpots.forEach(spot => {
      const tags = extractTags(spot);
      tags.forEach(tag => {
        const cleaned = tag.toLowerCase().trim();
        tagCounts[cleaned] = (tagCounts[cleaned] || 0) + 1;
        totalTagsCount++;
      });
    });

    let interestTags = [];
    const maxCount = Math.max(...Object.values(tagCounts), 0);

    if (maxCount > 0) {
      interestTags = Object.keys(tagCounts).map(tag => {
        const count = tagCounts[tag];
        const score = Math.round((count / maxCount) * 100);
        return { tag, score, count };
      }).sort((a, b) => b.score - a.score);
    } else {
      // Default initial DNA profile tags
      interestTags = [
        { tag: 'nature', score: 75, count: 0 },
        { tag: 'sightseeing', score: 60, count: 0 },
        { tag: 'adventure', score: 50, count: 0 }
      ];
    }

    // --- 5. Preferred States ---
    const stateCounts = {};
    user.trips.forEach(trip => {
      if (trip.destination && trip.destination.state) {
        const sName = trip.destination.state.name;
        stateCounts[sName] = (stateCounts[sName] || 0) + 1;
      }
    });

    const preferredStates = Object.keys(stateCounts)
      .sort((a, b) => stateCounts[b] - stateCounts[a])
      .slice(0, 3);

    // --- 6. Next Destination Drops (Marketing Recommendations) ---
    // Fetch all destinations with state and travel spots
    const allDestinations = await prisma.destination.findMany({
      include: {
        state: true,
        travelSpots: true
      }
    });

    const userVisitedDestinationIds = new Set();
    user.trips.forEach(trip => userVisitedDestinationIds.add(trip.destinationId));
    visitedSpots.forEach(spot => userVisitedDestinationIds.add(spot.destinationId));

    const untraveledDestinations = allDestinations.filter(dest => !userVisitedDestinationIds.has(dest.id));

    const recommendedDrops = untraveledDestinations.map(dest => {
      const destTagCounts = {};
      let totalDestTags = 0;

      dest.travelSpots.forEach(spot => {
        const tags = extractTags(spot);
        tags.forEach(t => {
          const cleaned = t.toLowerCase().trim();
          destTagCounts[cleaned] = (destTagCounts[cleaned] || 0) + 1;
          totalDestTags++;
        });
      });

      let overlapScore = 0;
      let matchedTags = [];

      if (totalDestTags > 0) {
        interestTags.forEach(ut => {
          if (destTagCounts[ut.tag]) {
            // weight the tag overlap score by user's preference level
            overlapScore += (ut.score / 100) * (destTagCounts[ut.tag] / totalDestTags);
            matchedTags.push(ut.tag);
          }
        });
      }

      // Normalize match score to a realistic percentage 40% - 98%
      let matchScore = 40;
      if (overlapScore > 0) {
        matchScore = Math.min(98, Math.round(40 + overlapScore * 200));
      } else {
        // base default score depending on spot counts (popularity)
        matchScore = Math.min(65, Math.round(35 + (dest.travelSpots.length * 2)));
      }

      // Generate a dynamic reason matching user preferences
      let reason = `Recommended destination with spots matching your traveler DNA.`;
      if (matchedTags.length > 0) {
        reason = `Great match for your love for ${matchedTags.slice(0, 2).join(' & ')} with ${dest.travelSpots.length} travel spots.`;
      }

      return {
        destinationId: dest.id,
        destinationName: dest.name,
        stateName: dest.state ? dest.state.name : 'India',
        matchScore,
        reason
      };
    })
    .sort((a, b) => b.matchScore - a.matchScore)
    .slice(0, 3);

    // --- 7. Generate Marketing Copy Campaign Presets ---
    const campaignPresets = generateCampaignPresets(
      user.fullName,
      dominantStyle,
      budgetTier,
      interestTags,
      recommendedDrops[0]
    );

    // Assemble final DNA profile JSON
    const dnaProfile = {
      travelStyle: dominantStyle,
      pace,
      budgetTier,
      metrics: {
        styleDistribution,
        averageBudget,
        totalTripsCount: user.trips.length,
        totalSpotsVisited: uniqueVisitedSpotIds.length,
        totalDistanceWalkedMinutes: totalWalkingMinutes
      },
      interestTags: interestTags.slice(0, 8), // top 8 tags
      preferredStates,
      recommendedDrops,
      campaignPresets,
      lastRecalculated: new Date().toISOString()
    };

    // Save DNA JSON back to the user row in database
    await prisma.user.update({
      where: { id: userId },
      data: { dna: dnaProfile }
    });

    logger.info(`Traveler DNA successfully saved for user ${userId}`);
    return dnaProfile;

  } catch (error) {
    logger.error('recalculateTravelerDNA service error:', error);
    throw error;
  }
}

module.exports = {
  recalculateTravelerDNA
};
