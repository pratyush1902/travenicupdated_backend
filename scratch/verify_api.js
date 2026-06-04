const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function verifyQuery() {
  console.log('🔍 Testing getTransportMarketplace query logic for Udaipur...');
  
  const city = 'Udaipur';
  const type = undefined; // 'ALL'

  try {
    const vehicles = await prisma.vehicleModel.findMany({
      where: type ? { type } : {},
      include: {
        listings: {
          where: city ? {
            status: 'AVAILABLE',
            provider: {
              city: {
                equals: city,
                mode: 'insensitive'
              }
            }
          } : { status: 'AVAILABLE' },
          include: { provider: true },
          orderBy: { pricePerDay: 'asc' },
        }
      }
    });

    const marketplace = vehicles
      .map(v => ({
        id: v.id,
        name: v.name,
        type: v.type,
        imageUrl: v.imageUrl,
        description: v.description,
        listings: v.listings.map(l => ({
          id: l.id,
          price: l.pricePerDay,
          provider: {
            id: l.provider.id,
            name: l.provider.name,
            phone: l.provider.phone,
            rating: l.provider.rating,
            city: l.provider.city
          }
        })),
        startingPrice: v.listings.length > 0 ? v.listings[0].pricePerDay : null,
        vendorCount: v.listings.length
      }))
      .filter(v => v.listings.length > 0);

    console.log(`\n✅ Query returned ${marketplace.length} vehicle models matching Udaipur:`);
    marketplace.forEach(v => {
      console.log(`- ${v.name} (${v.type}):`);
      v.listings.forEach(l => {
        console.log(`  * Vendor: ${l.provider.name} (Rating: ${l.provider.rating}) in ${l.provider.city} at ₹${l.price}/day`);
      });
    });

    // Test for Shillong
    console.log('\n🔍 Testing getTransportMarketplace query logic for Shillong...');
    const citySh = 'Shillong';
    const vehiclesSh = await prisma.vehicleModel.findMany({
      include: {
        listings: {
          where: {
            status: 'AVAILABLE',
            provider: {
              city: {
                equals: citySh,
                mode: 'insensitive'
              }
            }
          },
          include: { provider: true }
        }
      }
    });

    const marketplaceSh = vehiclesSh
      .map(v => ({
        name: v.name,
        listings: v.listings.map(l => ({
          price: l.pricePerDay,
          provider: { name: l.provider.name, city: l.provider.city }
        }))
      }))
      .filter(v => v.listings.length > 0);

    console.log(`\n✅ Query returned ${marketplaceSh.length} vehicle models matching Shillong:`);
    marketplaceSh.forEach(v => {
      console.log(`- ${v.name}:`);
      v.listings.forEach(l => {
        console.log(`  * Vendor: ${l.provider.name} in ${l.provider.city} at ₹${l.price}/day`);
      });
    });

  } catch (error) {
    console.error('Error during query verification:', error);
  } finally {
    await prisma.$disconnect();
  }
}

verifyQuery();
