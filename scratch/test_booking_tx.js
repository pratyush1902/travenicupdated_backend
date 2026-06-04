const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function run() {
  const paymentId = '47c104d2-be66-4377-a4d9-52f0366b4cd2';
  const razorpay_order_id = 'order_SpY5fOBtNTO0dX';
  const razorpay_payment_id = 'pay_fake_123456';
  const razorpay_signature = 'sig_fake_123456';

  const payment = await prisma.payment.findUnique({
    where: { id: paymentId }
  });

  if (!payment) {
    console.error('Payment not found');
    process.exit(1);
  }

  console.log('Starting transaction simulation...');
  const metadata = payment.metadata;
  const finalTripId = metadata.tripId;

  try {
    await prisma.$transaction(async (tx) => {
      // 1. Update Payment
      console.log('Updating payment status...');
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: 'SUCCESS',
          razorpayPaymentId: razorpay_payment_id,
          razorpaySignature: razorpay_signature,
        },
      });

      // 2. Create Bookings from Metadata Snapshot
      console.log('Creating bookings...');
      for (const item of metadata.items) {
        console.log('Processing item:', item.type);
        const bookingData = {
          userId: payment.userId,
          tripId: finalTripId,
          type: item.type,
          numberOfPersons: item.numberOfPersons,
          totalAmount: item.price,
          status: 'PAID',
          scheduledDate: item.scheduledDate ? new Date(item.scheduledDate) : null,
          razorpayOrderId: razorpay_order_id,
          razorpayPaymentId: razorpay_payment_id,
        };

        if (item.type === 'ACTIVITY') {
          bookingData.activityId = item.activityId;
        } else if (item.type === 'TRANSPORT') {
          const transport = await tx.tripTransport.upsert({
            where: { tripId: finalTripId },
            update: {
              listingId: item.transportListingId,
              rentalDetails: item.transportDetails,
            },
            create: {
              tripId: finalTripId,
              listingId: item.transportListingId,
              rentalDetails: item.transportDetails,
            },
          });
          bookingData.transportId = transport.id;
        }

        console.log('Creating booking with data:', bookingData);
        const newBooking = await tx.booking.create({
          data: bookingData,
        });
        console.log('Created booking ID:', newBooking.id);

        await tx.bookingStatusLog.create({
          data: {
            bookingId: newBooking.id,
            toStatus: 'PAID',
            note: 'Confirmed via atomic checkout.',
          },
        });
      }

      // 3. Clear Cart
      console.log('Clearing cart items...');
      const itemIds = metadata.items.map(i => i.id).filter(Boolean);
      console.log('Cart item IDs to delete:', itemIds);
      if (itemIds.length > 0) {
        const deleteCount = await tx.cartItem.deleteMany({
          where: { id: { in: itemIds } }
        });
        console.log('Deleted cart items count:', deleteCount);
      }
      
      throw new Error('ROLLBACK_FOR_TEST'); // We rollback so we don't mutate DB yet
    });
  } catch (err) {
    if (err.message === 'ROLLBACK_FOR_TEST') {
      console.log('SUCCESS! Transaction schema and code are fully valid.');
    } else {
      console.error('TRANSACTION FAILED WITH ERROR:', err);
    }
  }

  process.exit(0);
}

run();
