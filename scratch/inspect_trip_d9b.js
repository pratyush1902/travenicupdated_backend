const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const tripId = 'd9b46585-3641-416a-b8fe-41357a826054';

  console.log('\n=== ITINERARY DAYS (slots relation) ===');
  const itineraryDays = await prisma.itineraryDay.findMany({
    where: { tripId },
    include: {
      destination: true,
      slots: {
        include: {
          spots: {
            include: {
              spot: true
            }
          }
        }
      }
    },
    orderBy: { dayNumber: 'asc' }
  });
  
  for (const day of itineraryDays) {
    console.log(`\n--- Day ${day.dayNumber} (ID: ${day.id}) ---`);
    console.log(`Date: ${day.date}`);
    console.log(`Destination ID: ${day.destinationId}`);
    console.log(`Destination Name: ${day.destination?.name}`);
    console.log('Slots & Spots:');
    for (const slot of day.slots) {
      console.log(`  Slot ${slot.slotType}:`);
      for (const spotRef of slot.spots) {
        console.log(`    Spot: ${spotRef.spot?.name} (visitOrder=${spotRef.visitOrder})`);
      }
    }
  }

  await prisma.$disconnect();
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
