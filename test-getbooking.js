const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function test() {
  try {
    const booking = await prisma.booking.findFirst({
      include: {
        trip: {
          include: {
            destination: true,
            tripDays: {
              include: {
                itineraryItems: {
                  include: {
                    travelSpot: true,
                    activity: true,
                  },
                },
              },
            },
          },
        },
        activity: true,
        user: {
          select: { fullName: true, email: true },
        },
        statusLogs: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    console.log("Success:", !!booking);
  } catch (err) {
    console.error("Prisma Error:", err);
  } finally {
    await prisma.$disconnect();
  }
}

test();
