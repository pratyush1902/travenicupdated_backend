const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkData() {
  try {
    const trip = await prisma.trip.findFirst({
      where: { title: { contains: 'Jaipur' } },
      include: { tripDays: true }
    });

    if (!trip) {
      console.log('Trip not found');
      return;
    }

    console.log(`--- TRIP: ${trip.title} (${trip.id}) ---`);
    const tripDayIds = new Set(trip.tripDays.map(d => d.id));
    console.log('Trip itineraryDays IDs:', JSON.stringify([...tripDayIds], null, 2));

    const slots = await prisma.slot.findMany({
      include: { day: true }
    });

    console.log('--- SLOTS AUDIT ---');
    let jaipurSlots = 0;
    let brokenSlots = 0;

    for (const slot of slots) {
      if (tripDayIds.has(slot.dayId)) {
        jaipurSlots++;
        if (!slot.day) {
            console.error(`!!! CRITICAL: Slot ${slot.id} has dayId ${slot.dayId} but day relationship is NULL!`);
            brokenSlots++;
        } else {
            console.log(`Slot ${slot.id} -> Day ${slot.dayId} (Verified)`);
        }
      }
    }

    console.log(`Summary: Found ${jaipurSlots} slots for Jaipur. ${brokenSlots} broken.`);

  } catch (error) {
    console.error(error);
  } finally {
    await prisma.$disconnect();
  }
}

checkData();
