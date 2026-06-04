const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const path = require('path');

// Use absolute paths to be safe
const itineraryGeneratorPath = path.resolve(__dirname, '../src/services/itineraryGenerator');
const tripControllerPath = path.resolve(__dirname, '../src/controllers/trip.controller');

console.log(`🔍 Loading Generator from: ${itineraryGeneratorPath}`);
const { generateSmartItinerary } = require(itineraryGeneratorPath);

console.log(`🔍 Loading Controller from: ${tripControllerPath}`);
const { getDayTimeline } = require(tripControllerPath);

async function main() {
  console.log('🧪 Testing Route Calculation flow...');

  try {
    const trip = await prisma.trip.findFirst({
      include: { destination: true }
    });

    if (!trip) {
      console.error('❌ No trip found.');
      return;
    }

    console.log(`✅ Using Trip: ${trip.title} (${trip.id})`);
    await prisma.itineraryDay.deleteMany({ where: { tripId: trip.id } });

    console.log('🚗 Generating itinerary...');
    await generateSmartItinerary(trip.id);

    const itineraryDay = await prisma.itineraryDay.findFirst({
      where: { tripId: trip.id },
      include: {
        slots: {
          include: {
            spots: {
              include: { route: true, spot: true }
            }
          }
        }
      }
    });

    console.log('\n🔍 DB Results:');
    itineraryDay.slots.forEach(slot => {
       slot.spots.forEach(is => {
          if (is.routeId) {
            console.log(`  📍 ${is.spot.name}: Route Found ✅ Dist: ${is.route.distanceKm}km`);
          } else {
            console.log(`  📍 ${is.spot.name}: No route (First spot)`);
          }
       });
    });

    const req = { params: { id: trip.id, dayId: itineraryDay.id } };
    const res = {
      status: (code) => ({
        json: (data) => {
          console.log(`\n🏁 API Response (Day ${itineraryDay.dayNumber}):`);
          if (data.combined_polyline && data.combined_polyline.length > 0) {
             console.log(`✅ Polylines: ${data.combined_polyline.length} segments.`);
          } else {
             console.log('❌ No polylines returned.');
          }
          return data;
        }
      })
    };
    await getDayTimeline(req, res);

  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await prisma.$disconnect();
  }
}

main();
