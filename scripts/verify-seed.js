const prisma = require('../src/config/database');

async function verifySeed() {
  console.log('🔍 Verifying Database Counts...');

  try {
    const counts = {
      states: await prisma.state.count(),
      destinations: await prisma.destination.count(),
      travel_spots: await prisma.travelSpot.count(),
      activities: await prisma.activity.count(),
    };

    console.log('\n📊 Database Summary:');
    console.table(counts);

    if (counts.states >= 5 && counts.destinations >= 50 && counts.travel_spots >= 500 && counts.activities >= 100) {
      console.log('\n✅ Verification PASSED: All data requirements met.');
    } else {
      console.log('\n❌ Verification FAILED: Some counts are below requirements.');
    }

  } catch (error) {
    console.error('❌ Error during verification:', error);
  } finally {
    await prisma.$disconnect();
  }
}

verifySeed();
