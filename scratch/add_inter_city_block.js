const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function run() {
  const tripId = 'd9b46585-3641-416a-b8fe-41357a826054';
  try {
    // 1. Get Day 3
    const day3 = await prisma.itineraryDay.findFirst({
      where: {
        tripId,
        dayNumber: 3
      },
      include: {
        newSlots: {
          include: {
            blocks: true
          }
        }
      }
    });

    if (!day3) {
      console.log("❌ Day 3 not found");
      return;
    }

    console.log("📅 Day 3 details:");
    day3.newSlots.forEach(slot => {
      console.log(`Slot ID: ${slot.id}, Type: ${slot.slotType}, Position: ${slot.position}`);
      slot.blocks.forEach(block => {
        console.log(`  - Block: [${block.blockType}] ${block.title} (Order: ${block.orderIndex})`);
      });
    });

    // We want to insert an inter_destination travel block from Shillong Peak to Rainbow Falls
    // Let's find Shillong Peak (Day 2) and Rainbow Falls (Day 3)
    const shillongPeak = await prisma.travelSpot.findFirst({
      where: { name: { contains: 'Shillong Peak', mode: 'insensitive' } }
    });
    const rainbowFalls = await prisma.travelSpot.findFirst({
      where: { name: { contains: 'Rainbow Falls', mode: 'insensitive' } }
    });

    if (!shillongPeak || !rainbowFalls) {
      console.log("❌ Spots not found:", { shillongPeak: !!shillongPeak, rainbowFalls: !!rainbowFalls });
      return;
    }

    // Let's create a new TRAVEL slot on Day 3, or insert the travel block before Rainbow Falls in the same slot
    // Let's find the slot where Rainbow Falls is
    const targetSlot = day3.newSlots.find(s => s.blocks.some(b => b.spotId === rainbowFalls.id));
    if (!targetSlot) {
      console.log("❌ Rainbow Falls slot not found on Day 3");
      return;
    }

    console.log(`🎯 Inserting TRAVEL block into Slot ${targetSlot.id} at orderIndex 0...`);

    // Shift existing blocks' order index in this slot
    await prisma.block.updateMany({
      where: { slotId: targetSlot.id },
      data: { orderIndex: { increment: 1 } }
    });

    // Create the inter-destination travel block
    const newBlock = await prisma.block.create({
      data: {
        slotId: targetSlot.id,
        blockType: 'TRAVEL',
        title: 'Travel from Shillong to Cherrapunji',
        description: 'Scenic drive from Shillong Peak down to Cherrapunji valleys.',
        startTime: '09:00',
        endTime: '10:30',
        duration: 90,
        orderIndex: 0,
        fromSpotId: shillongPeak.id,
        toSpotId: rainbowFalls.id,
        distanceKm: 54,
        travelTimeMinutes: 90,
        travelType: 'inter_destination',
        metadata: {
          fromCity: 'Shillong',
          toCity: 'Cherrapunji'
        }
      }
    });

    console.log(`✅ Successfully created inter-destination TRAVEL block: "${newBlock.title}" (ID: ${newBlock.id})`);
  } catch (err) {
    console.error(err);
  } finally {
    await prisma.$disconnect();
  }
}

run();
