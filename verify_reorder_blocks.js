const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { reorderBlocks } = require('./src/controllers/itinerary.controller');

async function verify() {
  try {
    // 1. Find a slot with multiple blocks
    const slot = await prisma.slot.findFirst({
      where: { blocks: { some: {} } },
      include: { blocks: { orderBy: { orderIndex: 'asc' } } }
    });

    if (!slot || slot.blocks.length < 2) {
      console.log('No suitable slot found for testing.');
      return;
    }

    console.log(`Testing Slot: ${slot.id}`);
    console.log('Original Order:', slot.blocks.map(b => `${b.id.slice(0,5)} (idx:${b.orderIndex})`));

    const blockToMove = slot.blocks[slot.blocks.length - 1]; // Pick the last one
    const newPosition = slot.blocks[0].orderIndex; // Move to the first position

    console.log(`Moving block ${blockToMove.id.slice(0,5)} from ${blockToMove.orderIndex} to ${newPosition}`);

    const req = { body: { block_id: blockToMove.id, new_position: newPosition } };
    const res = {
        status: function(code) { this.statusCode = code; return this; },
        json: function(data) {
            console.log('Response:', data.message);
            if (data.blocks) {
                console.log('New Order:', data.blocks.map(b => `${b.id.slice(0,5)} (idx:${b.orderIndex})`));
                
                // Verify sequentiality
                const indices = data.blocks.map(b => b.orderIndex);
                const isSequential = indices.every((val, i) => i === 0 || val > indices[i-1]);
                console.log('Indices are sequential:', isSequential);
            }
        }
    };

    await reorderBlocks(req, res);

  } catch (err) {
    console.error('Test Error:', err);
  } finally {
    await prisma.$disconnect();
  }
}

verify();
