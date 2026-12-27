const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('Seeding Traveler DNA Quiz Configuration...');

  // Delete existing configurations for v1
  await prisma.travelerQuizQuestion.deleteMany({
    where: { quizVersion: 'v1' }
  });

  const questions = [
    {
      category: 'Pace',
      order: 1,
      question: 'You arrive at a destination at 2 PM and have the entire evening free. What sounds most exciting?',
      answers: [
        { answer: 'Find a local trail and explore it.', order: 1, weights: { adventure: 20, nature: 15, flexibility: 10 } },
        { answer: 'Find a quiet cafe and relax.', order: 2, weights: { relaxation: 20, luxury: 5 } },
        { answer: 'Visit a cultural landmark or museum.', order: 3, weights: { culture: 20, planning: 5 } },
        { answer: 'Find a bustling hostel or bar and meet other travelers.', order: 4, weights: { social: 20, flexibility: 10 } },
        { answer: 'Check into a premium spa or book a private experience.', order: 5, weights: { luxury: 20, relaxation: 10, budget: -15 } }
      ]
    },
    {
      category: 'Budget',
      order: 2,
      question: 'When planning your accommodation, what is your typical approach?',
      answers: [
        { answer: 'Cheapest possible option (dorm, tent) so I can spend on experiences.', order: 1, weights: { budget: 25, adventure: 10, social: 15, luxury: -20 } },
        { answer: 'A comfortable mid-range hotel or Airbnb with good reviews.', order: 2, weights: { planning: 15, relaxation: 10 } },
        { answer: 'A beautiful boutique hotel or luxury resort with all amenities.', order: 3, weights: { luxury: 25, relaxation: 15, budget: -25 } },
        { answer: 'A locally run homestay to understand the culture.', order: 4, weights: { culture: 20, social: 10 } }
      ]
    },
    {
      category: 'Spontaneity',
      order: 3,
      question: 'How do you structure your daily itinerary?',
      answers: [
        { answer: 'Meticulously planned by the hour, reservations booked in advance.', order: 1, weights: { planning: 25, flexibility: -20 } },
        { answer: 'One or two key activities per day, the rest is open.', order: 2, weights: { planning: 10, flexibility: 15, relaxation: 10 } },
        { answer: 'Completely open. I decide what to do when I wake up.', order: 3, weights: { flexibility: 25, adventure: 10, planning: -20 } }
      ]
    },
    {
      category: 'Food',
      order: 4,
      question: 'It is dinner time in a new city. Where are you eating?',
      answers: [
        { answer: 'The busiest street food stall with a line of locals.', order: 1, weights: { food: 20, culture: 15, adventure: 10, budget: 10 } },
        { answer: 'A highly rated fine-dining restaurant I booked weeks ago.', order: 2, weights: { food: 15, luxury: 20, planning: 15, budget: -15 } },
        { answer: 'A lively pub where I can drink and chat with people.', order: 3, weights: { social: 25, food: 5 } },
        { answer: 'Whatever is closest to my hotel; food isn’t the main focus.', order: 4, weights: { food: -10, relaxation: 10 } }
      ]
    },
    {
      category: 'Nature vs City',
      order: 5,
      question: 'Which of these views takes your breath away?',
      answers: [
        { answer: 'A rugged mountain peak after a long hike.', order: 1, weights: { nature: 25, adventure: 20 } },
        { answer: 'A pristine, isolated beach with crystal clear water.', order: 2, weights: { nature: 20, relaxation: 20 } },
        { answer: 'A glowing skyline of a bustling metropolis at night.', order: 3, weights: { culture: 10, social: 10, nature: -15 } },
        { answer: 'Ancient ruins overgrown with jungle.', order: 4, weights: { culture: 20, nature: 15, adventure: 10 } }
      ]
    }
  ];

  for (const q of questions) {
    await prisma.travelerQuizQuestion.create({
      data: {
        question: q.question,
        category: q.category,
        order: q.order,
        quizVersion: 'v1',
        isActive: true,
        answers: {
          create: q.answers.map(a => ({
            answer: a.answer,
            order: a.order,
            weights: a.weights,
            isActive: true
          }))
        }
      }
    });
  }

  console.log('Seed complete!');
}

main()
  .catch(e => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
