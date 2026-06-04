const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('Starting seeding of 30 additional travel spots and activities...');

  // 1. Create States
  const rajasthan = await prisma.state.upsert({
    where: { name: 'Rajasthan' },
    update: {},
    create: { 
      name: 'Rajasthan',
      code: 'RJ'
    },
  });

  const kerala = await prisma.state.upsert({
    where: { name: 'Kerala' },
    update: {},
    create: { 
      name: 'Kerala',
      code: 'KL'
    },
  });

  // 2. Create Destinations
  const jaipur = await prisma.destination.upsert({
    where: { slug: 'jaipur' },
    update: {},
    create: {
      name: 'Jaipur',
      slug: 'jaipur',
      description: 'The Pink City of India, known for its rich history and stunning architecture.',
      heroImage: 'https://images.unsplash.com/photo-1599661046289-e31887846eac?w=1200&q=80',
      stateId: rajasthan.id,
    },
  });

  const udaipur = await prisma.destination.upsert({
    where: { slug: 'udaipur' },
    update: {},
    create: {
      name: 'Udaipur',
      slug: 'udaipur',
      description: 'The City of Lakes, famous for its romantic setting and royal palaces.',
      heroImage: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=1200&q=80',
      stateId: rajasthan.id,
    },
  });

  const munnar = await prisma.destination.upsert({
    where: { slug: 'munnar' },
    update: {},
    create: {
      name: 'Munnar',
      slug: 'munnar',
      description: 'A breathtaking hill station in Kerala, famous for its tea plantations and mist-covered hills.',
      heroImage: 'https://images.unsplash.com/photo-1593693397690-362cb9666fc2?w=1200&q=80',
      stateId: kerala.id,
    },
  });

  const alleppey = await prisma.destination.upsert({
    where: { slug: 'alleppey' },
    update: {},
    create: {
      name: 'Alleppey',
      slug: 'alleppey',
      description: 'The Venice of the East, famous for its backwaters and houseboat cruises.',
      heroImage: 'https://images.unsplash.com/photo-1590001158193-798d3306f18c?w=1200&q=80',
      stateId: kerala.id,
    },
  });

  const spots = [
    // Jaipur
    {
      name: 'Amer Fort',
      description: 'A majestic fort located on a hill, featuring intricate Mughal and Rajput architecture.',
      type: 'Historical',
      latitude: 26.9855,
      longitude: 75.8513,
      destinationId: jaipur.id,
      visitDurationMinutes: 180,
      imageUrl: 'https://images.unsplash.com/photo-1585123334904-845d60e97b29?w=800&q=80',
      activity: {
        name: 'Elephant Ride and Fort Tour',
        description: 'Experience a royal elephant ride up the fort ramparts followed by a guided tour.',
        price: 1500,
        isBookable: true,
        durationMinutes: 120,
      }
    },
    {
      name: 'Hawa Mahal',
      description: 'The Palace of Winds, famous for its 953 small windows or jharokhas.',
      type: 'Historical',
      latitude: 26.9239,
      longitude: 75.8267,
      destinationId: jaipur.id,
      visitDurationMinutes: 60,
      imageUrl: 'https://images.unsplash.com/photo-1599661046289-e31887846eac?w=800&q=80',
      activity: {
        name: 'Palace Photo Session',
        description: 'Guided photography session to capture the best angles of Hawa Mahal.',
        price: 500,
        isBookable: true,
        durationMinutes: 45,
      }
    },
    {
      name: 'City Palace Jaipur',
      description: 'A complex of courtyards, gardens, and buildings, showing a blend of Rajasthani and Mughal architecture.',
      type: 'Historical',
      latitude: 26.9258,
      longitude: 75.8237,
      destinationId: jaipur.id,
      visitDurationMinutes: 120,
      imageUrl: 'https://images.unsplash.com/photo-1592500305630-419da01a7c33?w=800&q=80',
      activity: {
        name: 'Royal Museum Walk',
        description: 'A detailed walkthrough of the museum showcasing royal costumes and weapons.',
        price: 800,
        isBookable: true,
        durationMinutes: 90,
      }
    },
    {
      name: 'Jantar Mantar',
      description: 'An astronomical observatory built by Jai Singh II, featuring the world\'s largest stone sundial.',
      type: 'Historical',
      latitude: 26.9248,
      longitude: 75.8245,
      destinationId: jaipur.id,
      visitDurationMinutes: 90,
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=800&q=80',
      activity: {
        name: 'Astro-Navigation Class',
        description: 'Learn how ancient astronomers used these instruments to track stars.',
        price: 400,
        isBookable: true,
        durationMinutes: 60,
      }
    },
    {
      name: 'Nahargarh Fort',
      description: 'Offering panoramic views of the entire Jaipur city from the edge of the Aravalli Hills.',
      type: 'Viewpoint',
      latitude: 26.9374,
      longitude: 75.8155,
      destinationId: jaipur.id,
      visitDurationMinutes: 120,
      imageUrl: 'https://images.unsplash.com/photo-1603262110263-fb0112e7cc33?w=800&q=80',
      activity: {
        name: 'Sunset Dinner at Fort',
        description: 'Enjoy a traditional Rajasthani meal while watching the sun set over the city.',
        price: 2500,
        isBookable: true,
        durationMinutes: 150,
      }
    },
    {
      name: 'Jal Mahal',
      description: 'A stunning palace located in the middle of Man Sagar Lake.',
      type: 'Historical',
      latitude: 26.9535,
      longitude: 75.8462,
      destinationId: jaipur.id,
      visitDurationMinutes: 45,
      imageUrl: 'https://images.unsplash.com/photo-1599661046289-e31887846eac?w=800&q=80',
      activity: {
        name: 'Lakeside Camel Ride',
        description: 'A camel ride along the promenade facing the water palace.',
        price: 300,
        isBookable: true,
        durationMinutes: 30,
      }
    },
    {
      name: 'Albert Hall Museum',
      description: 'The oldest museum in the state, functioning as the state museum of Rajasthan.',
      type: 'Museum',
      latitude: 26.9116,
      longitude: 75.8193,
      destinationId: jaipur.id,
      visitDurationMinutes: 120,
      imageUrl: 'https://images.unsplash.com/photo-1603262110263-fb0112e7cc33?w=800&q=80',
      activity: {
        name: 'Evening Lighting Tour',
        description: 'See the museum beautifully lit up at night with a guide.',
        price: 400,
        isBookable: true,
        durationMinutes: 60,
      }
    },

    // Udaipur
    {
      name: 'Lake Pichola',
      description: 'An artificial fresh water lake, created in the year 1362 AD.',
      type: 'Nature',
      latitude: 24.5772,
      longitude: 73.6766,
      destinationId: udaipur.id,
      visitDurationMinutes: 90,
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=800&q=80',
      activity: {
        name: 'Sunset Boat Cruise',
        description: 'A relaxing boat ride on Lake Pichola passing the Lake Palace and Jag Mandir.',
        price: 1200,
        isBookable: true,
        durationMinutes: 60,
      }
    },
    {
      name: 'City Palace Udaipur',
      description: 'A palace complex situated in the city of Udaipur, built over a period of nearly 400 years.',
      type: 'Historical',
      latitude: 24.5764,
      longitude: 73.6835,
      destinationId: udaipur.id,
      visitDurationMinutes: 150,
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=800&q=80',
      activity: {
        name: 'Royal Heritage Walk',
        description: 'A deep dive into the Mewar dynasty history through the palace corridors.',
        price: 1000,
        isBookable: true,
        durationMinutes: 120,
      }
    },
    {
      name: 'Jag Mandir',
      description: 'A palace built on an island in Lake Pichola, also known as "Lake Garden Palace".',
      type: 'Historical',
      latitude: 24.5746,
      longitude: 73.6784,
      destinationId: udaipur.id,
      visitDurationMinutes: 90,
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=800&q=80',
      activity: {
        name: 'Island High Tea',
        description: 'High tea experience at the royal island palace.',
        price: 1800,
        isBookable: true,
        durationMinutes: 90,
      }
    },
    {
      name: 'Saheliyon-ki-Bari',
      description: 'A major garden and popular tourist space in Udaipur, famous for its fountains and kiosks.',
      type: 'Garden',
      latitude: 24.6015,
      longitude: 73.6845,
      destinationId: udaipur.id,
      visitDurationMinutes: 60,
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=800&q=80',
      activity: {
        name: 'Garden Stroll & Photo Op',
        description: 'Guided tour of the garden and help with clicking photos by the marble elephants.',
        price: 300,
        isBookable: true,
        durationMinutes: 45,
      }
    },
    {
      name: 'Monsoon Palace',
      description: 'Also known as Sajjan Garh Palace, it is a hilltop palatial residence overlooking the Fateh Sagar Lake.',
      type: 'Viewpoint',
      latitude: 24.5908,
      longitude: 73.6389,
      destinationId: udaipur.id,
      visitDurationMinutes: 120,
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=800&q=80',
      activity: {
        name: 'Jeep Safari to Hilltop',
        description: 'An exciting jeep ride up the winding roads to the Monsoon Palace.',
        price: 700,
        isBookable: true,
        durationMinutes: 90,
      }
    },
    {
      name: 'Bagore Ki Haveli',
      description: 'An ancient haveli that stands right on the waterfront of Lake Pichola at Gangori Ghat.',
      type: 'Historical',
      latitude: 24.5794,
      longitude: 73.6811,
      destinationId: udaipur.id,
      visitDurationMinutes: 90,
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=800&q=80',
      activity: {
        name: 'Cultural Folk Dance Show',
        description: 'Evening show featuring traditional Rajasthani puppet and folk dances.',
        price: 600,
        isBookable: true,
        durationMinutes: 60,
      }
    },
    {
      name: 'Fatehsagar Lake',
      description: 'The pride of the "City of Lakes", it is a picturesque artificial lake.',
      type: 'Nature',
      latitude: 24.6033,
      longitude: 73.6702,
      destinationId: udaipur.id,
      visitDurationMinutes: 90,
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=800&q=80',
      activity: {
        name: 'Speed Boat Ride',
        description: 'Exhilarating speed boat ride across the vast Fateh Sagar Lake.',
        price: 450,
        isBookable: true,
        durationMinutes: 20,
      }
    },
    {
      name: 'Vintage Car Museum',
      description: 'Showcases a collection of vintage and classic cars owned by the Maharana of Udaipur.',
      type: 'Museum',
      latitude: 24.5779,
      longitude: 73.6938,
      destinationId: udaipur.id,
      visitDurationMinutes: 60,
      imageUrl: 'https://images.unsplash.com/photo-1590050752117-238cb0fb12b1?w=800&q=80',
      activity: {
        name: 'Royal Garage Tour',
        description: 'Learn about the history and maintenance of these majestic vehicles.',
        price: 400,
        isBookable: true,
        durationMinutes: 45,
      }
    },

    // Munnar
    {
      name: 'Eravikulam National Park',
      description: 'Home to the endangered Nilgiri Tahr and the Neelakurinji flowers.',
      type: 'Nature',
      latitude: 10.1500,
      longitude: 77.0667,
      destinationId: munnar.id,
      visitDurationMinutes: 180,
      imageUrl: 'https://images.unsplash.com/photo-1593693397690-362cb9666fc2?w=800&q=80',
      activity: {
        name: 'Wildlife Safari',
        description: 'Bus safari through the national park to spot rare wildlife.',
        price: 800,
        isBookable: true,
        durationMinutes: 120,
      }
    },
    {
      name: 'Mattupetty Dam',
      description: 'A storage concrete gravity dam built in the mountains of Kerala.',
      type: 'Nature',
      latitude: 10.1064,
      longitude: 77.1235,
      destinationId: munnar.id,
      visitDurationMinutes: 90,
      imageUrl: 'https://images.unsplash.com/photo-1593693397690-362cb9666fc2?w=800&q=80',
      activity: {
        name: 'Lakeside Pedal Boating',
        description: 'Pedal boat ride in the serene waters of Mattupetty Dam.',
        price: 400,
        isBookable: true,
        durationMinutes: 30,
      }
    },
    {
      name: 'Tea Museum',
      description: 'The first of its kind in India, showcasing the growth and evolution of tea plantations in Munnar.',
      type: 'Museum',
      latitude: 10.0867,
      longitude: 77.0600,
      destinationId: munnar.id,
      visitDurationMinutes: 90,
      imageUrl: 'https://images.unsplash.com/photo-1593693397690-362cb9666fc2?w=800&q=80',
      activity: {
        name: 'Tea Tasting Experience',
        description: 'Sample various varieties of locally produced tea and learn about the processing.',
        price: 350,
        isBookable: true,
        durationMinutes: 60,
      }
    },
    {
      name: 'Anamudi Peak',
      description: 'The highest peak in South India and the Western Ghats.',
      type: 'Viewpoint',
      latitude: 10.1691,
      longitude: 77.0652,
      destinationId: munnar.id,
      visitDurationMinutes: 120,
      imageUrl: 'https://images.unsplash.com/photo-1593693397690-362cb9666fc2?w=800&q=80',
      activity: {
        name: 'Trek to Anamudi Base',
        description: 'Guided trek through the lush green forests to the base of the peak.',
        price: 1200,
        isBookable: true,
        durationMinutes: 180,
      }
    },
    {
      name: 'Kundala Lake',
      description: 'A beautiful lake with a nearby golf course and the famous cherry blossoms.',
      type: 'Nature',
      latitude: 10.1234,
      longitude: 77.2345,
      destinationId: munnar.id,
      visitDurationMinutes: 60,
      imageUrl: 'https://images.unsplash.com/photo-1593693397690-362cb9666fc2?w=800&q=80',
      activity: {
        name: 'Shikara Boat Ride',
        description: 'Romantic shikara boat ride on the calm waters of Kundala Lake.',
        price: 600,
        isBookable: true,
        durationMinutes: 45,
      }
    },
    {
      name: 'Atukkad Waterfalls',
      description: 'Scenic waterfalls nestled between hills and jungle.',
      type: 'Nature',
      latitude: 10.0543,
      longitude: 77.0432,
      destinationId: munnar.id,
      visitDurationMinutes: 60,
      imageUrl: 'https://images.unsplash.com/photo-1593693397690-362cb9666fc2?w=800&q=80',
      activity: {
        name: 'Waterfall Trek',
        description: 'Short guided trek through tea gardens to reach the falls.',
        price: 300,
        isBookable: true,
        durationMinutes: 60,
      }
    },
    {
      name: 'Pothamedu View Point',
      description: 'Offers spectacular views of the tea, coffee, and cardamom plantations.',
      type: 'Viewpoint',
      latitude: 10.0678,
      longitude: 77.0543,
      destinationId: munnar.id,
      visitDurationMinutes: 45,
      imageUrl: 'https://images.unsplash.com/photo-1593693397690-362cb9666fc2?w=800&q=80',
      activity: {
        name: 'Morning Mist Walk',
        description: 'Guided morning walk to witness the sunrise through the mist.',
        price: 250,
        isBookable: true,
        durationMinutes: 60,
      }
    },

    // Alleppey
    {
      name: 'Alleppey Backwaters',
      description: 'A network of interconnected canals, rivers, and inlets, a labyrinthine system.',
      type: 'Nature',
      latitude: 9.4981,
      longitude: 76.3329,
      destinationId: alleppey.id,
      visitDurationMinutes: 240,
      imageUrl: 'https://images.unsplash.com/photo-1590001158193-798d3306f18c?w=800&q=80',
      activity: {
        name: 'Houseboat Overnight Stay',
        description: 'Luxurious overnight cruise through the backwaters with traditional meals.',
        price: 12000,
        isBookable: true,
        durationMinutes: 1440,
      }
    },
    {
      name: 'Marari Beach',
      description: 'A quiet and pristine beach located near Alleppey.',
      type: 'Nature',
      latitude: 9.6000,
      longitude: 76.3000,
      destinationId: alleppey.id,
      visitDurationMinutes: 120,
      imageUrl: 'https://images.unsplash.com/photo-1590001158193-798d3306f18c?w=800&q=80',
      activity: {
        name: 'Lakeside Yoga Class',
        description: 'Beginner friendly yoga session on the beach at sunrise.',
        price: 800,
        isBookable: true,
        durationMinutes: 90,
      }
    },
    {
      name: 'Alappuzha Lighthouse',
      description: 'The lighthouse was built in 1862 and is a major tourist attraction.',
      type: 'Historical',
      latitude: 9.4925,
      longitude: 76.3216,
      destinationId: alleppey.id,
      visitDurationMinutes: 45,
      imageUrl: 'https://images.unsplash.com/photo-1590001158193-798d3306f18c?w=800&q=80',
      activity: {
        name: 'Panoramic View Climb',
        description: 'Climb the spiral stairs for a 360-degree view of the Arabian Sea.',
        price: 100,
        isBookable: true,
        durationMinutes: 30,
      }
    },
    {
      name: 'Punnamada Lake',
      description: 'The venue of the famous Nehru Trophy Boat Race.',
      type: 'Nature',
      latitude: 9.5000,
      longitude: 76.3500,
      destinationId: alleppey.id,
      visitDurationMinutes: 90,
      imageUrl: 'https://images.unsplash.com/photo-1590001158193-798d3306f18c?w=800&q=80',
      activity: {
        name: 'Snake Boat Rowing Trial',
        description: 'Learn the basics of rowing a traditional Kerala snake boat.',
        price: 1500,
        isBookable: true,
        durationMinutes: 120,
      }
    },
    {
      name: 'Krishnapuram Palace',
      description: 'A palace and museum built in the 18th century by Anizham Thirunal Marthanda Varma.',
      type: 'Historical',
      latitude: 9.1300,
      longitude: 76.5000,
      destinationId: alleppey.id,
      visitDurationMinutes: 90,
      imageUrl: 'https://images.unsplash.com/photo-1590001158193-798d3306f18c?w=800&q=80',
      activity: {
        name: 'Mural Art Workshop',
        description: 'Learn about the famous Gajendra Moksham mural painting from local artists.',
        price: 1200,
        isBookable: true,
        durationMinutes: 180,
      }
    },
    {
      name: 'Pathiramanal Island',
      description: 'A small island in the backwaters of Alappuzha, a haven for migratory birds.',
      type: 'Nature',
      latitude: 9.6167,
      longitude: 76.3833,
      destinationId: alleppey.id,
      visitDurationMinutes: 120,
      imageUrl: 'https://images.unsplash.com/photo-1590001158193-798d3306f18c?w=800&q=80',
      activity: {
        name: 'Bird Watching Tour',
        description: 'Guided island walk to spot rare migratory birds from Siberia and Europe.',
        price: 600,
        isBookable: true,
        durationMinutes: 120,
      }
    },
    {
      name: 'Ambalappuzha Sri Krishna Temple',
      description: 'Built in the typical Kerala architectural style, it is famous for its Palpayasam.',
      type: 'Religious',
      latitude: 9.3800,
      longitude: 76.3500,
      destinationId: alleppey.id,
      visitDurationMinutes: 60,
      imageUrl: 'https://images.unsplash.com/photo-1590001158193-798d3306f18c?w=800&q=80',
      activity: {
        name: 'Palpayasam Tasting',
        description: 'Taste the legendary sweet milk porridge offered at the temple.',
        price: 200,
        isBookable: true,
        durationMinutes: 30,
      }
    },
    {
      name: 'Vembanad Lake',
      description: 'The longest lake in India and the largest lake in the state of Kerala.',
      type: 'Nature',
      latitude: 9.5833,
      longitude: 76.4167,
      destinationId: alleppey.id,
      visitDurationMinutes: 120,
      imageUrl: 'https://images.unsplash.com/photo-1590001158193-798d3306f18c?w=800&q=80',
      activity: {
        name: 'Village Life Experience',
        description: 'Canoe ride through narrow canals to witness the authentic village life of Kerala.',
        price: 900,
        isBookable: true,
        durationMinutes: 180,
      }
    }
  ];

  for (const spot of spots) {
    const { activity, ...spotData } = spot;
    const createdSpot = await prisma.travelSpot.upsert({
      where: { name: spotData.name },
      update: spotData,
      create: spotData,
    });

    if (activity) {
      await prisma.activity.upsert({
        where: { id: `${createdSpot.id}-act` },
        update: {
          ...activity,
          travelSpotId: createdSpot.id,
        },
        create: {
          id: `${createdSpot.id}-act`,
          ...activity,
          travelSpotId: createdSpot.id,
        },
      });
    }
  }

  console.log('Seeded 30 additional travel spots and activities successfully!');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
