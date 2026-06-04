const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('🔍 Testing Day Timeline API...');

  // 1. Find a trip with itinerary days
  const trip = await prisma.trip.findFirst({
    where: { itineraryDays: { some: {} } },
    include: { itineraryDays: { take: 1 } }
  });

  if (!trip) {
    console.error('❌ No trip with itinerary days found. Please run a generator test first.');
    return;
  }

  const dayId = trip.itineraryDays[0].id;
  console.log(`✅ Using Trip: ${trip.id}, Day: ${dayId}`);

  // 2. Simulate API Call (directly using Prisma logic from controller for verification)
  const day = await prisma.itineraryDay.findUnique({
    where: { id: dayId },
    include: {
      slots: {
        orderBy: { startTime: 'asc' },
        include: {
          spots: {
            orderBy: { visitOrder: 'asc' },
            include: {
              spot: {
                select: {
                  id: true,
                  name: true,
                  imageUrl: true,
                  visitDurationMinutes: true,
                }
              }
            }
          }
        }
      }
    }
  });

  // 3. Format & Print
  const response = {
    day_number: day.dayNumber,
    date: day.date,
    slots: day.slots.map(slot => ({
      slot_type: slot.slotType,
      start_time: slot.startTime,
      end_time: slot.endTime,
      spots: slot.spots.map(is => ({
        spot_id: is.spot.id,
        name: is.spot.name,
        image: is.spot.imageUrl,
        visit_duration: is.spot.visitDurationMinutes,
        travel_time_from_previous: is.travelMinutesFromPrevious
      }))
    }))
  };

  console.log('\n📦 API Response Structure:');
  console.log(JSON.stringify(response, null, 2));

  // 4. Basic Assertions
  if (response.day_number && response.slots.length > 0) {
    console.log('\n✨ Verification Successful: Response contains day_number and slots.');
  } else {
    console.error('\n❌ Verification Failed: Missing day_number or slots.');
  }
}

main()
  .catch(e => console.error(e))
  .finally(() => prisma.$disconnect());
