const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function verify() {
  const dayId = '4893a22e-919b-48e0-866c-31cb25bca130';
  
  try {
    const day = await prisma.itineraryDay.findUnique({
      where: { id: dayId },
      include: {
        newSlots: {
          include: {
            blocks: true
          }
        }
      }
    });

    if (!day) {
      console.log('Day not found.');
      return;
    }

    let total_travel_minutes = 0;
    let total_activity_minutes = 0;

    day.newSlots.forEach(slot => {
      slot.blocks.forEach(block => {
        if (block.blockType === 'TRAVEL') {
          total_travel_minutes += block.travelTimeMinutes || 0;
        } else if (block.blockType !== 'FREE_TIME') {
          total_activity_minutes += block.duration || 0;
        }
      });
    });

    const total_active_minutes = total_travel_minutes + total_activity_minutes;
    let intensity = 'Relaxed';
    if (total_active_minutes > 540) {
      intensity = 'Packed';
    } else if (total_active_minutes >= 300) {
      intensity = 'Balanced';
    }

    console.log(JSON.stringify({
      dayId: day.id,
      dayNumber: day.dayNumber,
      total_travel_minutes,
      total_activity_minutes,
      total_active_minutes,
      intensity
    }, null, 2));

  } catch (err) {
    console.error('Prisma Error:', err);
  } finally {
    await prisma.$disconnect();
  }
}

verify();
