
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function debug() {
  try {
    const tripDay = await prisma.tripDay.findUnique({
      where: { id: process.argv[2] },
      include: {
        trip: {
          include: {
            destination: { select: { name: true } }
          }
        },
        itineraryItems: {
          orderBy: { orderIndex: 'asc' },
          include: {
            travelSpot: {
              include: {
                activities: true,
                routesFrom: true,
              }
            },
            activity: true,
          }
        }
      }
    });

    if (!tripDay) {
      console.log('Trip day not found');
      return;
    }

    console.log('TripDay found:', tripDay.id);

    // Format response and calculate logistics
    const spots = tripDay.itineraryItems.map((item, idx) => {
      const spot = item.travelSpot;
      let distanceFromPrev = null;
      let transportMode = 'car';

      if (idx > 0) {
        const prevItem = tripDay.itineraryItems[idx - 1];
        const prevSpot = prevItem.travelSpot;
        if (prevSpot && spot) {
          const route = prevSpot.routesFrom.find(r => r.toSpotId === spot.id);
          if (route) {
            distanceFromPrev = `${route.distanceKm} km`;
            transportMode = route.travelMode;
          }
        }
      }

      return {
        id: item.id,
        name: spot?.name || item.activity?.title || 'Unknown Activity',
        time: item.startTime,
        endTime: item.endTime,
        description: spot?.description || item.activity?.description || item.notes,
        image: spot?.imageUrl || item.activity?.imageUrl || 'https://images.unsplash.com/photo-1596422846543-75c6fc18a593?w=800&q=80',
        bestVisitTime: spot?.bestTimeToVisit || 'Flexible',
        entryFees: item.activity ? `₹${item.activity.pricePerPerson}` : (spot?.activities?.[0] ? `₹${spot.activities[0].pricePerPerson}` : 'Free'),
        distanceFromPrev,
        transportMode,
        proTip: item.notes || 'Carry water and wear comfortable shoes.',
        activities: spot?.activities?.map(a => a.title) || (item.activity ? [item.activity.title] : [])
      };
    });

    console.log('Successfully processed spots:', spots.length);
  } catch (error) {
    console.error('CRASH DETECTED:');
    console.error(error);
  } finally {
    await prisma.$disconnect();
  }
}

debug();
