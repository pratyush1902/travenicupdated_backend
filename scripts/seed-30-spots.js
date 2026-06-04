const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function seed() {
  console.log('🚀 Seeding 30 Travel Spots and 30 Activities...');

  try {
    const meghalayaId = '63a58e43-97c9-4bb2-8162-83af513bb143';
    const himachalId = '09d979e1-be1d-439c-badb-21c150ed4344';

    // 1. Create Dawki Destination
    const dawki = await prisma.destination.upsert({
      where: { slug: 'dawki' },
      update: {},
      create: {
        name: 'Dawki',
        slug: 'dawki',
        stateId: meghalayaId,
        description: 'Famous for the crystal clear Umngot River.',
        heroImage: 'https://images.unsplash.com/photo-1501785888041-af3ef285b470'
      }
    });

    const shillongId = 'fe0e022e-cf23-47a1-b98a-70665b0588ab';
    const cherrapunjiId = 'fb0ed9a0-a709-463f-84b7-630fc6f56a54';
    const manaliId = 'c502d284-61c1-43cb-9963-e9bac3020862';

    const spotsData = [
      // SHILLONG (8)
      { name: "Ward's Lake", slug: "wards-lake", dest: shillongId, lat: 25.5788, lng: 91.8831, type: "park", desc: "Artificial lake with garden." },
      { name: "Lady Hydari Park", slug: "lady-hydari-park", dest: shillongId, lat: 25.5688, lng: 91.8831, type: "park", desc: "Japanese style park with a mini zoo." },
      { name: "Don Bosco Museum", slug: "don-bosco-museum", dest: shillongId, lat: 25.5922, lng: 91.8815, type: "museum", desc: "A hexagonal shaped museum showcasing indigenous cultures." },
      { name: "Laitlum Canyons", slug: "laitlum-canyons", dest: shillongId, lat: 25.45, lng: 91.85, type: "viewpoint", desc: "Panoramic views of the canyons and hills." },
      { name: "Sweet Falls", slug: "sweet-falls", dest: shillongId, lat: 25.55, lng: 91.92, type: "waterfall", desc: "One of the steepest waterfalls in Shillong." },
      { name: "Shillong Peak", slug: "shillong-peak", dest: shillongId, lat: 25.53, lng: 91.85, type: "viewpoint", desc: "Highest point in Shillong offering city views." },
      { name: "Mawphlang Sacred Forest", slug: "mawphlang-sacred-forest", dest: shillongId, lat: 25.45, lng: 91.75, type: "park", desc: "Ancient forest preserved by traditional religious belief." },
      { name: "Police Bazar", slug: "police-bazar", dest: shillongId, lat: 25.57, lng: 91.88, type: "market", desc: "The main shopping hub of Shillong." },

      // CHERRAPUNJI (10)
      { name: "Nohkalikai Falls", slug: "nohkalikai-falls", dest: cherrapunjiId, lat: 25.27, lng: 91.68, type: "waterfall", desc: "The tallest plunge waterfall in India." },
      { name: "Seven Sisters Falls", slug: "seven-sisters-falls", dest: cherrapunjiId, lat: 25.24, lng: 91.75, type: "waterfall", desc: "Seven segmented waterfall." },
      { name: "Mawsmai Cave", slug: "mawsmai-cave", dest: cherrapunjiId, lat: 25.22, lng: 91.72, type: "cave", desc: "Pre-historic limestone caves." },
      { name: "Arwah Cave", slug: "arwah-cave", dest: cherrapunjiId, lat: 25.28, lng: 91.71, type: "cave", desc: "Famous for its fossils and stalactite formations." },
      { name: "Eco Park", slug: "eco-park", dest: cherrapunjiId, lat: 25.26, lng: 91.73, type: "park", desc: "Views of the Sylhet plains of Bangladesh." },
      { name: "Double Decker Living Root Bridge", slug: "root-bridge", dest: cherrapunjiId, lat: 25.25, lng: 91.67, type: "trek", desc: "Famous natural bridge grown from rubber trees." },
      { name: "Rainbow Falls", slug: "rainbow-falls", dest: cherrapunjiId, lat: 25.24, lng: 91.66, type: "waterfall", desc: "Trek beyond the root bridge to see rainbows in the spray." },
      { name: "Dainthlen Falls", slug: "dainthlen-falls", dest: cherrapunjiId, lat: 25.3, lng: 91.7, type: "waterfall", desc: "Large waterfall with soft limestone carvings." },
      { name: "Wei Sawdong Falls", slug: "wei-sawdong", dest: cherrapunjiId, lat: 25.31, lng: 91.71, type: "waterfall", desc: "Three-tier waterfall with turquoise water." },
      { name: "Thangkharang Park", slug: "thangkharang-park", dest: cherrapunjiId, lat: 25.18, lng: 91.73, type: "park", desc: "Overlooking the Kynrem Falls and Bangladesh plains." },

      // DAWKI (10)
      { name: "Umngot River", slug: "umngot-river", dest: dawki.id, lat: 25.18, lng: 92.02, type: "lake", desc: "Crystal clear water where boats look like they are floating in air." },
      { name: "Dawki Bridge", slug: "dawki-bridge", dest: dawki.id, lat: 25.17, lng: 92.01, type: "viewpoint", desc: "Suspension bridge over the Umngot River." },
      { name: "Shnongpdeng Village", slug: "shnongpdeng", dest: dawki.id, lat: 25.2, lng: 92.03, type: "village", desc: "Hub for water activities in crystal clear water." },
      { name: "Krang Suri Falls", slug: "krang-suri", dest: dawki.id, lat: 25.35, lng: 92.2, type: "waterfall", desc: "Stunning blue water falls in Jaintia Hills." },
      { name: "Byrdaw Falls", slug: "byrdaw-falls", dest: dawki.id, lat: 25.25, lng: 92.1, type: "waterfall", desc: "Hidden waterfall near Pomshutia." },
      { name: "Tyrshi Falls", slug: "tyrshi-falls", dest: dawki.id, lat: 25.45, lng: 92.2, type: "waterfall", desc: "Beautiful falls on the Shillong-Jowai road." },
      { name: "Jowai Market", slug: "jowai-market", dest: dawki.id, lat: 25.44, lng: 92.2, type: "market", desc: "Local market in the heart of Jaintia Hills." },
      { name: "Nartiang Monoliths", slug: "nartiang-monoliths", dest: dawki.id, lat: 25.57, lng: 92.2, type: "village", desc: "Largest collection of monoliths in the world." },
      { name: "Thadlaskein Lake", slug: "thadlaskein-lake", dest: dawki.id, lat: 25.47, lng: 92.2, type: "lake", desc: "A historical lake revered by the Pnar people." },
      { name: "Phe Phe Falls", slug: "phe-phe-falls", dest: dawki.id, lat: 25.3, lng: 92.3, type: "waterfall", desc: "Two-step waterfall in a scenic location." },

      // MANALI (2)
      { name: "Hadimba Devi Temple", slug: "hadimba-temple", dest: manaliId, lat: 32.24, lng: 77.18, type: "temple", desc: "Ancient cave temple dedicated to Hidimbi Devi." },
      { name: "Solang Valley", slug: "solang-valley", dest: manaliId, lat: 32.31, lng: 77.15, type: "park", desc: "Side valley at the top of the Kullu Valley, famous for adventure sports." }
    ];

    for (const spot of spotsData) {
      const createdSpot = await prisma.travelSpot.upsert({
        where: { slug: spot.slug },
        update: {
          destinationId: spot.dest,
          latitude: spot.lat,
          longitude: spot.lng,
          type: spot.type,
          description: spot.desc,
          priorityScore: Math.floor(Math.random() * 5) + 5
        },
        create: {
          name: spot.name,
          slug: spot.slug,
          destinationId: spot.dest,
          latitude: spot.lat,
          longitude: spot.lng,
          type: spot.type,
          description: spot.desc,
          visitDurationMinutes: 60 + Math.floor(Math.random() * 120),
          priorityScore: Math.floor(Math.random() * 5) + 5,
          recommendedVisitSlot: spot.type === 'market' ? 'evening' : 'morning',
          imageUrl: `https://source.unsplash.com/featured/?${spot.type},nature,india&sig=${Math.random()}`
        }
      });

      // Create an activity for each spot
      await prisma.activity.upsert({
        where: { id: createdSpot.id + "-act" }, // Dummy deterministic ID for upsert
        update: {
          name: `Guided tour of ${spot.name}`,
          price: 200 + Math.floor(Math.random() * 2000),
          durationMinutes: createdSpot.visitDurationMinutes
        },
        create: {
          id: createdSpot.id + "-act",
          name: `Guided tour of ${spot.name}`,
          description: `A comprehensive guided experience at ${spot.name}.`,
          price: 200 + Math.floor(Math.random() * 2000),
          travelSpotId: createdSpot.id,
          isBookable: true,
          durationMinutes: createdSpot.visitDurationMinutes
        }
      });
    }

    console.log('✅ Successfully seeded 30 spots and 30 activities.');

  } catch (error) {
    console.error('❌ Seeding failed:', error);
  } finally {
    await prisma.$disconnect();
  }
}

seed();
