const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('🔍 Verifying hierarchical itinerary query...');

  const trip = await prisma.trip.findFirst({
    orderBy: { createdAt: 'desc' },
    include: {
      itineraryDays: {
        orderBy: { dayNumber: 'asc' },
        include: {
          slots: {
            orderBy: { startTime: 'asc' },
            include: {
              spots: {
                orderBy: { visitOrder: 'asc' },
                include: {
                  spot: {
                    select: { id: true, name: true, latitude: true, longitude: true }
                  }
                }
              }
            }
          }
        }
      }
    }
  });

  if (!trip) {
    console.error('❌ No trip found!');
    return;
  }

  console.log('✅ Trip Found:', trip.title);
  console.log('✅ Days Count:', trip.itineraryDays.length);

  trip.itineraryDays.forEach(day => {
    console.log(`\n📅 Day ${day.dayNumber} (${day.date.toISOString().split('T')[0]})`);
    day.slots.forEach(slot => {
      console.log(`  🕒 Slot: ${slot.slotType} (${slot.startTime} - ${slot.endTime})`);
      slot.spots.forEach(is => {
        console.log(`    📍 Spot: ${is.spot.name} (Order: ${is.visitOrder}, Travel: ${is.travelMinutesFromPrevious}m)`);
      });
    });
  });

  console.log('\n✨ Verification complete!');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
