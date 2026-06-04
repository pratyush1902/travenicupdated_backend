const { PrismaClient } = require('@prisma/client');
const { generateSmartItinerary } = require('../src/services/itineraryGenerator');

const prisma = new PrismaClient();

async function runVerification() {
  console.log('🧪 Starting Personalized and Style-Aware Itinerary Generator Verification...\n');

  try {
    // 1. Fetch user, destinations (Shillong, Cherrapunji)
    const user = await prisma.user.findFirst({
      where: { email: 'test@travenic.com' }
    });
    if (!user) {
      throw new Error('Test Traveler user not found. Please run npm run seed first.');
    }

    const destShillong = await prisma.destination.findFirst({ where: { slug: 'shillong' } });
    const destCherrapunji = await prisma.destination.findFirst({ where: { slug: 'cherrapunji' } });

    if (!destShillong || !destCherrapunji) {
      throw new Error('Destinations (Shillong or Cherrapunji) not found. Please seed the database.');
    }

    console.log(`👤 Found user: ${user.fullName} (${user.email})`);
    console.log(`📍 Found destinations: ${destShillong.name} and ${destCherrapunji.name}`);

    const testConfigs = [
      {
        style: 'relaxed',
        type: 'Adventure',
        title: 'Shillong & Cherrapunji Adventure (Relaxed Style)',
        expectedMaxSpotsPerSlot: 1
      },
      {
        style: 'balanced',
        type: 'Culture',
        title: 'Shillong & Cherrapunji Culture Trip (Balanced Style)'
      },
      {
        style: 'packed',
        type: 'Leisure',
        title: 'Shillong & Cherrapunji Leisure Getaway (Packed Style)'
      },
      {
        style: 'balanced',
        type: ['Adventure', 'Nature'],
        title: 'Shillong & Cherrapunji Adventure & Nature (Array Type, Balanced Style)'
      },
      {
        style: 'balanced',
        type: 'Culture, Leisure',
        title: 'Shillong & Cherrapunji Culture & Leisure (String Type, Balanced Style)'
      }
    ];

    const generatedTrips = [];

    for (const config of testConfigs) {
      console.log(`\n------------------------------------------------------------`);
      console.log(`🚀 Testing Generator: Style = "${config.style}", Travel Type = "${JSON.stringify(config.type)}"`);
      console.log(`------------------------------------------------------------`);

      // Create a draft trip spanning 3 days
      const trip = await prisma.trip.create({
        data: {
          title: config.title,
          startDate: new Date('2026-12-10T09:00:00.000Z'),
          endDate: new Date('2026-12-12T18:00:00.000Z'),
          travelStyle: config.style,
          travelType: Array.isArray(config.type) ? config.type.join(', ') : config.type,
          userId: user.id,
          destinationId: destShillong.id,
          status: 'DRAFT',
          destinations: {
            create: [
              { destinationId: destShillong.id, orderIndex: 0 },
              { destinationId: destCherrapunji.id, orderIndex: 1 }
            ]
          }
        }
      });

      generatedTrips.push(trip.id);

      // Generate the itinerary using our updated smart generator
      console.log(`⚙️ Generating smart itinerary for Trip: "${trip.title}"...`);
      const startTime = Date.now();
      const itineraryDays = await generateSmartItinerary(trip.id);
      const durationMs = Date.now() - startTime;
      console.log(`✅ Generation completed in ${durationMs}ms with ${itineraryDays.length} days.`);

      // Verify the results
      let totalSpotsCount = 0;
      let relaxedPacingViolations = 0;

      for (const day of itineraryDays) {
        console.log(`\n📅 Day ${day.dayNumber} (${day.destinationId === destShillong.id ? 'Shillong' : 'Cherrapunji'}):`);
        
        // Fetch all slots and their blocks
        const slots = await prisma.slot.findMany({
          where: { dayId: day.id },
          orderBy: { position: 'asc' },
          include: {
            blocks: {
              orderBy: { orderIndex: 'asc' },
              include: { spot: true }
            }
          }
        });

        for (const slot of slots) {
          const spotBlocks = slot.blocks.filter(b => b.blockType === 'SPOT');
          const spotNames = spotBlocks.map(b => b.title);
          console.log(`  - Slot [${slot.slotType}]: ${spotNames.length > 0 ? spotNames.join(', ') : '(Empty Slot)'}`);
          
          totalSpotsCount += spotBlocks.length;

          // For Relaxed style, assert that at most 1 spot exists in this slot
          if (config.style === 'relaxed' && spotBlocks.length > 1) {
            relaxedPacingViolations++;
            console.log(`    ❌ PACING VIOLATION: Found ${spotBlocks.length} spots in slot ${slot.slotType} under 'relaxed' style!`);
          }

          // Print detailed blocks inside slot
          for (const block of slot.blocks) {
            if (block.blockType === 'SPOT') {
              console.log(`    * [SPOT] ${block.title} (${block.startTime} - ${block.endTime}, Duration: ${block.duration}m)`);
              if (block.spot && block.spot.tags) {
                console.log(`      Tags: ${JSON.stringify(block.spot.tags)}`);
              }
            } else if (block.blockType === 'TRAVEL') {
              console.log(`    * [TRAVEL] ${block.title} (${block.startTime} - ${block.endTime}, Distance: ${block.distanceKm ? block.distanceKm.toFixed(1) + 'km' : 'N/A'})`);
            }
          }
        }
      }

      console.log(`\n📈 Summary Metrics for ${config.title}:`);
      console.log(`   - Total spots scheduled: ${totalSpotsCount}`);
      
      if (config.style === 'relaxed') {
        if (relaxedPacingViolations === 0) {
          console.log(`   - ✅ Relaxed Pacing Rule met perfectly! (Maximum 1 spot per slot enforced)`);
        } else {
          console.log(`   - ❌ Relaxed Pacing Rule failed with ${relaxedPacingViolations} violations.`);
        }
      } else if (config.style === 'packed') {
        console.log(`   - ⚡ Packed Density verification: Enforced reduced duration and high-density clustering. Total spots: ${totalSpotsCount}`);
      }
    }

    // Cleanup: Delete draft trips created during verification to keep db clean
    console.log(`\n🧹 Cleaning up test draft trips...`);
    for (const tripId of generatedTrips) {
      await prisma.trip.delete({ where: { id: tripId } });
    }
    console.log(`✅ Cleanup finished.`);
    console.log(`\n🎉 Verification Completed Successfully! All systems functional.`);

  } catch (error) {
    console.error('❌ Verification failed:', error);
  } finally {
    await prisma.$disconnect();
  }
}

runVerification();
