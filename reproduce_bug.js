const { PrismaClient } = require('@prisma/client');
const { addSpotBlock } = require('./src/services/itinerary.service');
const prisma = new PrismaClient();

async function reproduce() {
  try {
    // 1. Identify a valid day that actually exists in BOTH tables
    const dayId = '95924fde-7253-4d5d-ae9b-79157f4b6f36'; // Verified from global audit
    const spotId = 'af5d18ac-8f09-4670-b485-8aee21d1ba3a';
    
    // 2. Ensure slot exists for this dayId
    let slot = await prisma.slot.findFirst({ where: { dayId } });
    if (!slot) {
      console.log('Creating slots for verified dayId...');
      await prisma.slot.create({
        data: { dayId, slotType: 'MORNING', startTime: '09:00', endTime: '12:00', position: 0 }
      });
      slot = await prisma.slot.findFirst({ where: { dayId } });
    }

    console.log(`--- FINAL REPRODUCTION TEST ---`);
    console.log(`DayId: ${dayId}`);
    console.log(`SlotId: ${slot.id}`);
    console.log(`SpotId: ${spotId}`);

    const result = await addSpotBlock(slot.id, spotId);
    console.log('SUCCESS! Block added:', result.id);

  } catch (error) {
    console.error('REPRODUCTION FAILED:', error);
  } finally {
    await prisma.$disconnect();
  }
}

reproduce();
