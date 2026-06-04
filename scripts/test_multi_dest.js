const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { generateSmartItinerary } = require('../src/services/itineraryGenerator');

async function test() {
  console.log('--- Testing Multi-Destination Generation ---');
  
  // 1. Find the trip from the screenshot (Shimla + Kasol)
  const trip = await prisma.trip.findFirst({
    where: { title: { contains: 'Shimla' } }, // Best guess
    include: { destinations: true }
  });

  if (!trip) {
    console.log('No matching trip found. Creating a test trip...');
    // I already seeded Himachal, so I can use those IDs
    const himachal = await prisma.state.findUnique({ where: { name: 'Himachal Pradesh' } });
    const shimla = await prisma.destination.findUnique({ where: { slug: 'shimla' } });
    const kasol = await prisma.destination.findUnique({ where: { slug: 'kasol' } });

    if (!shimla || !kasol) {
       console.error('Seeded data missing. Run seed_himachal.js first.');
       process.exit(1);
    }

    const newTrip = await prisma.trip.create({
      data: {
        title: 'Shimla & Kasol Test Trip',
        startDate: new Date('2026-03-21'),
        endDate: new Date('2026-03-23'), // 3 days
        travelerCount: 1,
        travelStyle: 'Balanced',
        userId: (await prisma.user.findFirst()).id,
        stateId: himachal.id,
        destinationId: shimla.id,
        destinations: {
          create: [
            { destinationId: shimla.id, orderIndex: 0 },
            { destinationId: kasol.id, orderIndex: 1 }
          ]
        }
      }
    });
    
    console.log(`Generated Itinerary for Trip: ${newTrip.id}`);
    const result = await generateSmartItinerary(newTrip.id);
    logResult(result);
  } else {
    console.log(`Generating Itinerary for Existing Trip: ${trip.id}`);
    const result = await generateSmartItinerary(trip.id);
    logResult(result);
  }
}

function logResult(itinerary) {
  const report = {
    days: itinerary.map(day => ({
      dayNumber: day.dayNumber,
      destinationId: day.destinationId,
      spots: day.newSlots.flatMap(slot => 
        slot.blocks.filter(b => b.blockType === 'SPOT').map(b => ({
          title: b.title,
          spotId: b.spotId
        }))
      )
    })),
    checks: {}
  };

  const allSpotIds = report.days.flatMap(d => d.spots.map(s => s.spotId));
  const uniqueSpotIds = new Set(allSpotIds);
  report.checks.no_repeats = (allSpotIds.length === uniqueSpotIds.size);
  
  const destinationsUsed = new Set(report.days.map(d => d.destinationId));
  report.checks.multi_dest = (destinationsUsed.size > 1);

  require('fs').writeFileSync('test_report.json', JSON.stringify(report, null, 2));
  console.log('--- Test Report Written to test_report.json ---');
  console.log('No Repeats:', report.checks.no_repeats);
  console.log('Multi Dest:', report.checks.multi_dest);
}

test().catch(console.error).finally(() => prisma.$disconnect());
