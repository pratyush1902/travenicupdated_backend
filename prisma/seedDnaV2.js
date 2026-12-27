const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const QUESTIONS = [
  {
    order: 1,
    emoji: "🏨",
    question: "You land in a new place at 3 PM. Your hotel check-in is at 6.",
    options: [
      { label: "Drop the bag and go explore.", emoji: "🥾", weights: { adventure: 15, pace: 15, comfort: -10 } },
      { label: "Find a cafe and slowly take it in.", emoji: "☕", weights: { relaxation: 20, comfort: 10, pace: -15 } },
      { label: "Perfect. Time to start the itinerary.", emoji: "🗺️", weights: { planning: 25, pace: 10 } },
      { label: "Find the hostel/bar and meet people.", emoji: "🍻", weights: { social: 25, spontaneity: 10 } },
      { label: "Find the most photogenic spot nearby.", emoji: "📸", weights: { photography: 25, offbeat: 5 } }
    ]
  },
  {
    order: 2,
    emoji: "🆓",
    question: "You get a completely free day.",
    options: [
      { label: "Find a trail nobody recommended.", emoji: "🥾", weights: { adventure: 12, nature: 10, offbeat: 20, spontaneity: 15 } },
      { label: "Find a quiet cafe and do absolutely nothing.", emoji: "☕", weights: { relaxation: 25, comfort: 10, pace: -15 } },
      { label: "Build the perfect day before leaving.", emoji: "🗺️", weights: { planning: 25, comfort: 5 } },
      { label: "Wander without a map and see what happens.", emoji: "🧭", weights: { spontaneity: 25, offbeat: 10, planning: -20 } }
    ]
  },
  {
    order: 3,
    emoji: "🌄",
    question: "Your ideal travel day energy:",
    options: [
      { label: "Sunrise trek", emoji: "🌅", weights: { nature: 20, adventure: 15, comfort: -15, pace: 15 } },
      { label: "Easy morning, slow coffee", emoji: "☀️", weights: { relaxation: 25, comfort: 15, pace: -20 } },
      { label: "Explore all day, sleep by 10", emoji: "🏞️", weights: { pace: 20, planning: 10 } },
      { label: "Late-night adventure", emoji: "🌙", weights: { nightlife: 25, social: 15, pace: 10 } }
    ]
  },
  {
    order: 4,
    emoji: "💰",
    question: "₹3,000 saved on accommodation means...",
    options: [
      { label: "More days to travel", emoji: "🎒", weights: { budgetSensitivity: 25, pace: 10 } },
      { label: "Better food experiences", emoji: "🍜", weights: { food: 25, budgetSensitivity: -10 } },
      { label: "More activities and tickets", emoji: "🥾", weights: { adventure: 15, culture: 15, budgetSensitivity: -10 } },
      { label: "I upgrade my next stay anyway", emoji: "🛏️", weights: { luxury: 25, comfort: 20, budgetSensitivity: -25 } }
    ]
  },
  {
    order: 5,
    emoji: "👋",
    question: "You arrive at a hostel/hotel where everyone is hanging out...",
    options: [
      { label: "Join immediately", emoji: "🗣️", weights: { social: 25, spontaneity: 10 } },
      { label: "Say hello slowly", emoji: "👋", weights: { social: 10, relaxation: 5 } },
      { label: "Observe first", emoji: "📱", weights: { social: -10, relaxation: 10 } },
      { label: "Go explore alone", emoji: "🚶", weights: { social: -25, offbeat: 10 } }
    ]
  },
  {
    order: 6,
    emoji: "📋",
    question: "Your bus leaves tomorrow at 8 AM...",
    options: [
      { label: "Everything planned and packed tonight", emoji: "📋", weights: { planning: 25, comfort: 10 } },
      { label: "Rough plan, flexible execution", emoji: "🗺️", weights: { planning: 5, spontaneity: 10 } },
      { label: "I'll figure it out in the morning", emoji: "😌", weights: { spontaneity: 20, planning: -20 } },
      { label: "I'll probably wake up at 7:50", emoji: "😂", weights: { spontaneity: 25, planning: -25 } }
    ]
  },
  {
    order: 7,
    emoji: "📍",
    question: "Your planned viewpoint is packed with tourists.",
    options: [
      { label: "Take the classic photo and leave.", emoji: "📸", weights: { photography: 20, comfort: 5 } },
      { label: "Hike further up to escape the crowd.", emoji: "🥾", weights: { adventure: 20, offbeat: 20, comfort: -15 } },
      { label: "Sit down and enjoy it anyway.", emoji: "😌", weights: { relaxation: 15, social: 10 } },
      { label: "Find a local guide to show me a secret spot.", emoji: "🧭", weights: { localExperience: 25, offbeat: 15 } }
    ]
  },
  {
    order: 8,
    emoji: "🍽️",
    question: "It's time for dinner in a new city.",
    options: [
      { label: "Find the highly-rated fine dining.", emoji: "🥂", weights: { luxury: 20, food: 20, budgetSensitivity: -20 } },
      { label: "Eat street food where the locals are.", emoji: "🍜", weights: { localExperience: 25, food: 15, budgetSensitivity: 15 } },
      { label: "Find a familiar global chain.", emoji: "🍔", weights: { comfort: 25, localExperience: -20 } },
      { label: "Cook in the hostel/Airbnb.", emoji: "🍳", weights: { budgetSensitivity: 25, social: 10 } }
    ]
  },
  {
    order: 9,
    emoji: "🌧️",
    question: "It starts pouring rain unexpectedly.",
    options: [
      { label: "Put on a poncho and keep going.", emoji: "☔", weights: { adventure: 15, pace: 15 } },
      { label: "Duck into a museum or gallery.", emoji: "🏛️", weights: { culture: 25, relaxation: 5 } },
      { label: "Cafe time. Perfect.", emoji: "☕", weights: { relaxation: 20, comfort: 15 } },
      { label: "Run to a pub and make friends.", emoji: "🍻", weights: { social: 25, nightlife: 15 } }
    ]
  },
  {
    order: 10,
    emoji: "🧳",
    question: "How do you pack?",
    options: [
      { label: "One small backpack. Ultra-light.", emoji: "🎒", weights: { comfort: -20, adventure: 15, budgetSensitivity: 10 } },
      { label: "Carry-on only, but organized.", emoji: "🧳", weights: { planning: 15, comfort: 10 } },
      { label: "Checked bag. I need options.", emoji: "👗", weights: { luxury: 10, comfort: 20, planning: -10 } },
      { label: "Two heavy bags. Bring it all.", emoji: "🏋️", weights: { luxury: 20, comfort: 25, pace: -15 } }
    ]
  },
  {
    order: 11,
    emoji: "🗣️",
    question: "A local strikes up a conversation.",
    options: [
      { label: "Chat for hours and change my plans.", emoji: "🤝", weights: { localExperience: 25, social: 20, spontaneity: 20 } },
      { label: "Polite chat, then back to the itinerary.", emoji: "👋", weights: { planning: 15, social: 5 } },
      { label: "Smile and keep walking.", emoji: "🚶", weights: { social: -15, comfort: 10 } },
      { label: "Ask them for a hidden food recommendation.", emoji: "🍜", weights: { food: 20, localExperience: 20 } }
    ]
  },
  {
    order: 12,
    emoji: "🖼️",
    question: "What's your stance on museums?",
    options: [
      { label: "Must visit every major one.", emoji: "🏛️", weights: { culture: 25, pace: 10 } },
      { label: "Only the truly unique or weird ones.", emoji: "🧐", weights: { culture: 10, offbeat: 20 } },
      { label: "If it's raining, sure.", emoji: "🌧️", weights: { culture: -5, spontaneity: 10 } },
      { label: "I'd rather be outside.", emoji: "🏞️", weights: { nature: 20, culture: -15 } }
    ]
  },
  {
    order: 13,
    emoji: "🔋",
    question: "Your phone has 5% battery left and you're lost.",
    options: [
      { label: "Panic and find a charger immediately.", emoji: "🔌", weights: { comfort: 20, planning: 15, adventure: -10 } },
      { label: "Ask locals for directions.", emoji: "🗣️", weights: { social: 15, localExperience: 10, spontaneity: 10 } },
      { label: "Enjoy being disconnected.", emoji: "🌿", weights: { adventure: 20, relaxation: 10, offbeat: 15 } },
      { label: "Take one last photo before it dies.", emoji: "📸", weights: { photography: 25, spontaneity: 5 } }
    ]
  },
  {
    order: 14,
    emoji: "🚗",
    question: "Getting around a new city:",
    options: [
      { label: "Walk everywhere. 25k steps.", emoji: "👟", weights: { pace: 20, budgetSensitivity: 15, comfort: -15 } },
      { label: "Local buses/trains.", emoji: "🚌", weights: { localExperience: 20, budgetSensitivity: 20 } },
      { label: "Rent a scooter/car.", emoji: "🛵", weights: { adventure: 15, spontaneity: 15 } },
      { label: "Uber/Taxis only.", emoji: "🚕", weights: { comfort: 25, luxury: 15, budgetSensitivity: -20 } }
    ]
  },
  {
    order: 15,
    emoji: "🎟️",
    question: "The famous attraction costs ₹5,000 for a 1-hour tour.",
    options: [
      { label: "Book it. It's iconic for a reason.", emoji: "💳", weights: { luxury: 15, budgetSensitivity: -25 } },
      { label: "Look for a free viewpoint nearby.", emoji: "👀", weights: { budgetSensitivity: 20, offbeat: 15 } },
      { label: "Spend that money on an amazing dinner instead.", emoji: "🍷", weights: { food: 25, luxury: 10 } },
      { label: "Go find a local festival for free.", emoji: "🎉", weights: { localExperience: 20, culture: 15, budgetSensitivity: 15 } }
    ]
  }
];

async function seed() {
  console.log('Seeding Traveler DNA v2...');

  // Disable existing versions
  await prisma.travelerDNAQuizVersion.updateMany({
    data: { isActive: false }
  });

  const version = await prisma.travelerDNAQuizVersion.create({
    data: {
      version: 1,
      title: 'Production Quiz v1',
      isActive: true
    }
  });

  for (const q of QUESTIONS) {
    const question = await prisma.travelerDNAQuestion.create({
      data: {
        quizVersionId: version.id,
        question: q.question,
        order: q.order,
        emoji: q.emoji,
      }
    });

    for (let i = 0; i < q.options.length; i++) {
      const opt = q.options[i];
      await prisma.travelerDNAAnswerOption.create({
        data: {
          questionId: question.id,
          label: opt.label,
          emoji: opt.emoji,
          order: i + 1,
          signalWeights: opt.weights
        }
      });
    }
  }

  console.log('Successfully seeded 15 questions and answer options.');
}

seed().catch(e => {
  console.error(e);
  process.exit(1);
}).finally(async () => {
  await prisma.$disconnect();
});
