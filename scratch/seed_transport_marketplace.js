const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function seedMarketplace() {
  console.log('🌱 Seeding Transport Marketplace...');

  // 1. Providers in Jaipur
  const p1 = await prisma.transportProvider.upsert({
    where: { id: 'p1' },
    update: {},
    create: { id: 'p1', name: 'Royal Brothers', phone: '+91 98765 43210', rating: 4.9, city: 'Jaipur' }
  });
  const p2 = await prisma.transportProvider.upsert({
    where: { id: 'p2' },
    update: {},
    create: { id: 'p2', name: 'WheelStreet', phone: '+91 88888 77777', rating: 4.5, city: 'Jaipur' }
  });
  const p3 = await prisma.transportProvider.upsert({
    where: { id: 'p3' },
    update: {},
    create: { id: 'p3', name: 'Jaipur Bike Rentals', phone: '+91 77777 66666', rating: 4.2, city: 'Jaipur' }
  });

  // Providers in Udaipur
  const pUd1 = await prisma.transportProvider.upsert({
    where: { id: 'p_ud1' },
    update: {},
    create: { id: 'p_ud1', name: 'Udaipur Wheels', phone: '+91 91111 22222', rating: 4.8, city: 'Udaipur' }
  });
  const pUd2 = await prisma.transportProvider.upsert({
    where: { id: 'p_ud2' },
    update: {},
    create: { id: 'p_ud2', name: 'Lake City Rentals', phone: '+91 92222 33333', rating: 4.4, city: 'Udaipur' }
  });

  // Providers in Munnar
  const pMn1 = await prisma.transportProvider.upsert({
    where: { id: 'p_mn1' },
    update: {},
    create: { id: 'p_mn1', name: 'Munnar Rider', phone: '+91 93333 44444', rating: 4.7, city: 'Munnar' }
  });
  const pMn2 = await prisma.transportProvider.upsert({
    where: { id: 'p_mn2' },
    update: {},
    create: { id: 'p_mn2', name: 'Western Ghats Rentals', phone: '+91 94444 55555', rating: 4.6, city: 'Munnar' }
  });

  // Providers in Alleppey
  const pAl1 = await prisma.transportProvider.upsert({
    where: { id: 'p_al1' },
    update: {},
    create: { id: 'p_al1', name: 'Alleppey Cruise Commutes', phone: '+91 95555 66666', rating: 4.3, city: 'Alleppey' }
  });

  // Providers in Shillong
  const pSh1 = await prisma.transportProvider.upsert({
    where: { id: 'p_sh1' },
    update: {},
    create: { id: 'p_sh1', name: 'Shillong Hills Ride', phone: '+91 96666 77777', rating: 4.9, city: 'Shillong' }
  });

  // 2. Vehicle Models
  const v1 = await prisma.vehicleModel.upsert({
    where: { id: 'v1' },
    update: {},
    create: { 
      id: 'v1', 
      name: 'Royal Enfield Classic 350', 
      type: 'RENTAL_BIKE', 
      imageUrl: 'https://images.unsplash.com/photo-1558981403-c5f9899a28bc?w=400&q=80',
      description: 'The iconic cruiser for Indian roads.'
    }
  });

  const v2 = await prisma.vehicleModel.upsert({
    where: { id: 'v2' },
    update: {},
    create: { 
      id: 'v2', 
      name: 'Honda Activa 6G', 
      type: 'RENTAL_BIKE', 
      imageUrl: 'https://images.unsplash.com/photo-1594913785162-e6786b42defb?w=400&q=80',
      description: 'Perfect for city lanes.'
    }
  });

  const v3 = await prisma.vehicleModel.upsert({
    where: { id: 'v3' },
    update: {},
    create: { 
      id: 'v3', 
      name: 'Maruti Swift', 
      type: 'RENTAL_CAR', 
      imageUrl: 'https://images.unsplash.com/photo-1549399542-7e3f8b79c341?w=400&q=80',
      description: 'Comfortable family hatchback.'
    }
  });

  // 3. Listings (Multi-vendor for Classic 350 - Jaipur)
  await prisma.transportListing.upsert({
    where: { id: 'l1' },
    update: {},
    create: { id: 'l1', vehicleModelId: v1.id, providerId: p1.id, pricePerDay: 1200 }
  });
  await prisma.transportListing.upsert({
    where: { id: 'l2' },
    update: {},
    create: { id: 'l2', vehicleModelId: v1.id, providerId: p2.id, pricePerDay: 1100 }
  });
  await prisma.transportListing.upsert({
    where: { id: 'l3' },
    update: {},
    create: { id: 'l3', vehicleModelId: v1.id, providerId: p3.id, pricePerDay: 1000 }
  });

  // Listings for Activa - Jaipur
  await prisma.transportListing.upsert({
    where: { id: 'l4' },
    update: {},
    create: { id: 'l4', vehicleModelId: v2.id, providerId: p1.id, pricePerDay: 450 }
  });
  await prisma.transportListing.upsert({
    where: { id: 'l5' },
    update: {},
    create: { id: 'l5', vehicleModelId: v2.id, providerId: p2.id, pricePerDay: 500 }
  });

  // --- Udaipur Listings ---
  await prisma.transportListing.upsert({
    where: { id: 'l_ud1' },
    update: {},
    create: { id: 'l_ud1', vehicleModelId: v1.id, providerId: pUd1.id, pricePerDay: 1300 }
  });
  await prisma.transportListing.upsert({
    where: { id: 'l_ud2' },
    update: {},
    create: { id: 'l_ud2', vehicleModelId: v2.id, providerId: pUd2.id, pricePerDay: 400 }
  });
  await prisma.transportListing.upsert({
    where: { id: 'l_ud3' },
    update: {},
    create: { id: 'l_ud3', vehicleModelId: v3.id, providerId: pUd1.id, pricePerDay: 2200 }
  });

  // --- Munnar Listings ---
  await prisma.transportListing.upsert({
    where: { id: 'l_mn1' },
    update: {},
    create: { id: 'l_mn1', vehicleModelId: v1.id, providerId: pMn1.id, pricePerDay: 1400 }
  });
  await prisma.transportListing.upsert({
    where: { id: 'l_mn2' },
    update: {},
    create: { id: 'l_mn2', vehicleModelId: v2.id, providerId: pMn2.id, pricePerDay: 600 }
  });

  // --- Alleppey Listings ---
  await prisma.transportListing.upsert({
    where: { id: 'l_al1' },
    update: {},
    create: { id: 'l_al1', vehicleModelId: v2.id, providerId: pAl1.id, pricePerDay: 550 }
  });

  // --- Shillong Listings ---
  await prisma.transportListing.upsert({
    where: { id: 'l_sh1' },
    update: {},
    create: { id: 'l_sh1', vehicleModelId: v1.id, providerId: pSh1.id, pricePerDay: 1500 }
  });
  await prisma.transportListing.upsert({
    where: { id: 'l_sh2' },
    update: {},
    create: { id: 'l_sh2', vehicleModelId: v3.id, providerId: pSh1.id, pricePerDay: 2500 }
  });

  console.log('✅ Marketplace seeded with multi-city multi-vendor data.');
  process.exit(0);
}

seedMarketplace();
