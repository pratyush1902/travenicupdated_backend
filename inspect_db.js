const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function globalAudit() {
  try {
    const allDays = await prisma.itineraryDay.findMany({ select: { id: true, dayNumber: true, tripId: true } });
    console.log('--- ALL ITINERARY DAYS ---');
    console.log(JSON.stringify(allDays, null, 2));

    const allSlots = await prisma.slot.findMany({ select: { id: true, dayId: true, slotType: true } });
    console.log('--- ALL SLOTS ---');
    console.log(JSON.stringify(allSlots, null, 2));

    const dayIdSet = new Set(allDays.map(d => d.id));
    console.log('--- CONSISTENCY CHECK ---');
    for (const slot of allSlots) {
        if (!dayIdSet.has(slot.dayId)) {
            console.error(`ERROR: Slot ${slot.id} points to MISSING dayId ${slot.dayId}`);
        } else {
            console.log(`Slot ${slot.id} OK (Points to Day ${slot.dayId})`);
        }
    }

  } catch (error) {
    console.error(error);
  } finally {
    await prisma.$disconnect();
  }
}

globalAudit();
