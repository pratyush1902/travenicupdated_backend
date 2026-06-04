const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const tripId = 'fd8c9691-4a8c-417f-b1b9-539bd2dcaaf0';
  const bookings = await prisma.booking.findMany({
    where: { tripId }
  });
  console.log('Bookings for trip:', JSON.stringify(bookings, null, 2));

  const cartItems = await prisma.cartItem.findMany({
    where: { tripId }
  });
  console.log('Cart Items for trip:', JSON.stringify(cartItems, null, 2));

  await prisma.$disconnect();
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
