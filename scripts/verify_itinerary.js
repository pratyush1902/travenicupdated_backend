const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { generateSmartItinerary } = require('../src/services/itineraryGenerator');

async function main() {
  const tripId = '2899423d-e7c0-4f8f-bd63-afaaa0d040ae';
  
  // Test styles
  const styles = ['relaxed', 'balanced', 'packed'];
  
  for (const style of styles) {
    console.log(`\n=== Testing Style: ${style.toUpperCase()} ===`);
    try {
      // Mock the style in the generator call context or just update the trip temporarily
      await prisma.trip.update({ where: { id: tripId }, data: { travelStyle: style } });
      
      const itinerary = await generateSmartItinerary(tripId);
      let totalSpots = 0;

      itinerary.forEach(day => {
        let dayBlocks = 0;
        console.log(`\nDay ${day.dayNumber} Timeline:`);
        day.newSlots.forEach(slot => {
          console.log(`  [Slot: ${slot.slotType} ${slot.startTime}-${slot.endTime}]`);
          slot.blocks.forEach(block => {
            const typeInfo = block.spot ? `[${block.spot.type}]` : '';
            console.log(`    - ${block.startTime} - ${block.endTime} | ${block.blockType.padEnd(6)} | ${block.title.padEnd(20)} ${typeInfo}`);
            dayBlocks++;
          });
        });
        totalSpots += day.newSlots.reduce((acc, s) => acc + s.blocks.filter(b => b.blockType === 'SPOT').length, 0);
      });
      
      const maxExpected = { relaxed: 3, balanced: 5, packed: 7 }[style];
      const avgSpots = totalSpots / itinerary.length;
      if (avgSpots <= maxExpected) {
        console.log(`  SUCCESS: ${style} — avg ${avgSpots.toFixed(1)} spots/day (max ${maxExpected}). Generator logic correct.`);
      } else {
        console.error(`  !!! ERROR: Expected <=${maxExpected} spots/day, got ${avgSpots.toFixed(1)}`);
      }
    } catch (error) {
      console.error(`Error testing style ${style}:`, error);
    }
  }
  
  await prisma.$disconnect();
}

main();
