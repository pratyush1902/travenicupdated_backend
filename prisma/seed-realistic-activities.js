const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function seedRealisticActivities() {
  console.log('🌱 Seeding Realistic Travel Activities...');

  // Clean existing activities
  await prisma.activity.deleteMany();
  console.log('🧹 Cleaned existing activities.');

  const spotActivities = {
    'umiam-lake': [
      {
        name: 'Speedboat Thrill Ride',
        description: 'Experience the rush of speeding across Umiam Lake with majestic hills in the background.',
        price: 400,
        durationMinutes: 20,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1559136555-9303baea8ebd?w=800&q=80'
      },
      {
        name: 'Lakeside Camping & BBQ',
        description: 'Spend a night in cozy dome tents right by the waters of Umiam Lake, complete with bonfire and local grilled delicacies.',
        price: 2200,
        durationMinutes: 720,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1504280390367-361c6d9f38f4?w=800&q=80'
      },
      {
        name: 'Scenic Kayaking Session',
        description: 'Explore the peaceful coves of Umiam Lake at your own pace in a single or double kayak.',
        price: 750,
        durationMinutes: 60,
        difficulty: 'Moderate',
        imageUrl: 'https://images.unsplash.com/photo-1544551763-46a013bb70d5?w=800&q=80'
      }
    ],
    'elephant-falls': [
      {
        name: 'Waterfall Photography Walk',
        description: 'Learn composition and long-exposure techniques to capture the three-tiered Elephant Falls beautifully.',
        price: 600,
        durationMinutes: 90,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05?w=800&q=80'
      }
    ],
    'shillong-peak': [
      {
        name: 'Binocular City View Tour',
        description: 'Enjoy high-magnification binocular access at the peak for a panoramic bird\'s-eye view of Shillong, guided by a local.',
        price: 150,
        durationMinutes: 30,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?w=800&q=80'
      }
    ],
    'wards-lake': [
      {
        name: 'Ornate Paddle Boating',
        description: 'Paddle an elegant boat around the horseshoe-shaped Ward\'s Lake, surrounded by seasonal flower beds.',
        price: 250,
        durationMinutes: 30,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1516690561799-46d8f74f9abf?w=800&q=80'
      }
    ],
    'don-bosco-museum': [
      {
        name: 'Indigenous Culture Guided Tour',
        description: 'A curated walkthrough of all 7 floors showcasing the vibrant indigenous heritage, attire, and art of Northeast India.',
        price: 300,
        durationMinutes: 120,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1587974928442-77dc3e5dba70?w=800&q=80'
      }
    ],
    'laitlum-canyons': [
      {
        name: 'Canyon Rim Sunset Hike',
        description: 'A spectacular hike along the edge of the deep gorges of Laitlum as the sun sinks below the clouds.',
        price: 800,
        durationMinutes: 120,
        difficulty: 'Moderate',
        imageUrl: 'https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?w=800&q=80'
      }
    ],
    'police-bazar': [
      {
        name: 'Shillong Street Food Crawl',
        description: 'Savor regional delicacies like Jadoh, Dohneiiong, and freshly brewed local teas at Shillong\'s bustling market square.',
        price: 750,
        durationMinutes: 90,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1563245372-f21724e3856d?w=800&q=80'
      }
    ],
    'mawphlang-sacred-forest': [
      {
        name: 'Khasi Sacred Forest Walk',
        description: 'Enter the ancient, untouched grove with a local Khasi guide to learn about traditional conservation, rituals, and medicinal flora.',
        price: 600,
        durationMinutes: 120,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1581412039211-13768f54c93f?w=800&q=80'
      }
    ],
    'root-bridge': [
      {
        name: 'Rainbow Falls Extreme Trek',
        description: 'Hike deep into the lush Sohra valley beyond the root bridges to reach the pristine, turquoise pools of Rainbow Falls.',
        price: 1500,
        durationMinutes: 300,
        difficulty: 'Hard',
        imageUrl: 'https://images.unsplash.com/photo-1622312217621-3e0e7136cd7b?w=800&q=80'
      },
      {
        name: 'Nongriat Eco-Village Stay',
        description: 'Immerse yourself in local lifestyle with a homestay experience including traditional dinner at the valley bottom.',
        price: 1800,
        durationMinutes: 720,
        difficulty: 'Moderate',
        imageUrl: 'https://images.unsplash.com/photo-1501785888041-af3ef285b470?w=800&q=80'
      }
    ],
    'nohkalikai-falls': [
      {
        name: 'Nohkalikai Gorge View Hike',
        description: 'Trek along the rim of the gorge for an alternative, dramatic perspective of India\'s tallest plunge waterfall.',
        price: 1000,
        durationMinutes: 150,
        difficulty: 'Moderate',
        imageUrl: 'https://images.unsplash.com/photo-1622312217621-3e0e7136cd7b?w=800&q=80'
      }
    ],
    'mawsmai-cave': [
      {
        name: 'Limestone Caving Adventure',
        description: 'Squeeze through narrow, lit passages and admire complex stalactite and stalagmite formations inside Mawsmai Cave.',
        price: 400,
        durationMinutes: 60,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=800&q=80'
      }
    ],
    'arwah-cave': [
      {
        name: 'Fossil Hunting & Spelunking',
        description: 'Go deep into the dark, watery chambers of Arwah Cave to find ancient shell and fish fossils embedded in limestone.',
        price: 500,
        durationMinutes: 90,
        difficulty: 'Moderate',
        imageUrl: 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=800&q=80'
      }
    ],
    'wei-sawdong': [
      {
        name: 'Wei Sawdong Forest Trek',
        description: 'A steep bamboo-ladder descent through thick jungle to reach the three-tiered emerald pools of Wei Sawdong.',
        price: 800,
        durationMinutes: 120,
        difficulty: 'Hard',
        imageUrl: 'https://images.unsplash.com/photo-1626442651478-f71f65306cc9?w=800&q=80'
      }
    ],
    'hawa-mahal': [
      {
        name: 'Rooftop Sunrise Photography',
        description: 'Capture the perfect golden-hour shot of Hawa Mahal\'s facade from a curated rooftop cafe with a local photographer.',
        price: 650,
        durationMinutes: 90,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1599661046289-e31897846e41?w=800&q=80'
      }
    ],
    'amer-fort': [
      {
        name: 'Fort Heritage Walking Tour',
        description: 'Walk back in time through the Sheesh Mahal, Diwan-i-Aam, and tunnels of the fort with a certified historian.',
        price: 800,
        durationMinutes: 120,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1590050752117-23a9d7fc2173?w=800&q=80'
      },
      {
        name: 'Amer Fort Sunset Jeep Safari',
        description: 'A thrilling jeep ride through the rugged Aravali hills behind the fort for a stunning panoramic sunset view.',
        price: 1800,
        durationMinutes: 150,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1533473359331-0135ef1b58bf?w=800&q=80'
      }
    ],
    'city-palace': [
      {
        name: 'Peacock Gate Photography Walk',
        description: 'Get exclusive access tips to capture the stunning seasonal gates and royal courtyard architecture.',
        price: 750,
        durationMinutes: 90,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1602187340333-e1afeb6c3383?w=800&q=80'
      }
    ],
    'jantar-mantar': [
      {
        name: 'Astronomical Wonders Tour',
        description: 'Learn how the world\'s largest stone sundial and astronomical instruments calculate time to 2-second accuracy.',
        price: 400,
        durationMinutes: 75,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1587573088697-b4fa104646fe?w=800&q=80'
      }
    ],
    'nahargarh': [
      {
        name: 'Sunrise Hill Cycling Tour',
        description: 'Pedal up the scenic, winding forest roads of Nahargarh hills in the cool morning air for a view over the Pink City.',
        price: 1200,
        durationMinutes: 180,
        difficulty: 'Moderate',
        imageUrl: 'https://images.unsplash.com/photo-1485965120184-e220f721d03e?w=800&q=80'
      }
    ],
    'jal-mahal': [
      {
        name: 'Lake Promenade Heritage Walk',
        description: 'A peaceful sunset stroll along the lakeside walkway, uncovering legends of the floating palace and local bird species.',
        price: 300,
        durationMinutes: 60,
        difficulty: 'Easy',
        imageUrl: 'https://images.unsplash.com/photo-1599661046289-e31897846e41?w=800&q=80'
      }
    ]
  };

  let totalSeeded = 0;

  for (const slug of Object.keys(spotActivities)) {
    const spot = await prisma.travelSpot.findUnique({
      where: { slug }
    });

    if (!spot) {
      console.log(`⚠️ Spot with slug "${slug}" not found in database. Skipping activities.`);
      continue;
    }

    const activities = spotActivities[slug];
    for (const act of activities) {
      const actId = `act-${slug}-${act.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      await prisma.activity.upsert({
        where: { id: actId },
        update: {
          name: act.name,
          description: act.description,
          price: act.price,
          durationMinutes: act.durationMinutes,
          difficulty: act.difficulty,
          imageUrl: act.imageUrl,
          travelSpotId: spot.id,
          isBookable: true,
          vendorRequired: false
        },
        create: {
          id: actId,
          name: act.name,
          description: act.description,
          price: act.price,
          durationMinutes: act.durationMinutes,
          difficulty: act.difficulty,
          imageUrl: act.imageUrl,
          travelSpotId: spot.id,
          isBookable: true,
          vendorRequired: false
        }
      });
      totalSeeded++;
    }
    console.log(`✅ Seeded ${activities.length} activities for spot "${spot.name}" (${slug})`);
  }

  console.log(`\n🎉 Completed! Seeded a total of ${totalSeeded} high-quality activities.`);
}

seedRealisticActivities()
  .catch((e) => {
    console.error('❌ Failed to seed activities:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
