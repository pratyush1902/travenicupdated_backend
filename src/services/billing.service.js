const prisma = require('../config/database');
const logger = require('../utils/logger');
const { v4: uuidv4 } = require('uuid');

/**
 * Calculates and creates a bill for a booking.
 * Amounts are handled in paise (integer).
 */
async function generateBillForBooking(bookingId) {
  try {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        trip: {
          include: {
            tripDays: {
              include: {
                itineraryItems: {
                  include: { activity: true }
                }
              }
            }
          }
        }
      }
    });

    if (!booking) throw new Error('Booking not found');

    // 1. Calculate Subtotal (Sum of activities * persons)
    let subtotalPaise = 0;
    const billItemsData = [];

    booking.trip.tripDays.forEach(day => {
      day.itineraryItems.forEach(item => {
        if (item.activity) {
          const itemTotal = Math.round(item.activity.pricePerPerson * 100) * booking.numberOfPersons;
          subtotalPaise += itemTotal;
          
          billItemsData.push({
            description: `Activity: ${item.activity.title}`,
            quantity: booking.numberOfPersons,
            unitPrice: Math.round(item.activity.pricePerPerson * 100),
            totalPrice: itemTotal
          });
        }
      });
    });

    // 2. Platform Fee (5%)
    const platformFeePaise = Math.round(subtotalPaise * 0.05);

    // 3. Tax (18% GST on subtotal + platform fee)
    const taxPaise = Math.round((subtotalPaise + platformFeePaise) * 0.18);

    // 4. Grand Total
    const grandTotalPaise = subtotalPaise + platformFeePaise + taxPaise;

    // 5. Create Bill and Items in a transaction
    const billNumber = `TRV-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    const bill = await prisma.$transaction(async (tx) => {
      // Check if bill already exists
      const existingBill = await tx.bill.findUnique({ where: { bookingId } });
      if (existingBill) {
        // Delete old bill and items to regenerate
        await tx.billItem.deleteMany({ where: { billId: existingBill.id } });
        await tx.bill.delete({ where: { id: existingBill.id } });
      }

      return await tx.bill.create({
        data: {
          billNumber,
          subtotal: subtotalPaise,
          platformFee: platformFeePaise,
          taxAmount: taxPaise,
          grandTotal: grandTotalPaise,
          bookingId,
          billItems: {
            create: billItemsData
          }
        },
        include: { billItems: true }
      });
    });

    logger.info(`Bill generated: ${bill.billNumber} for booking ${bookingId}`);
    return bill;
  } catch (error) {
    logger.error('generateBillForBooking error:', error);
    throw error;
  }
}

module.exports = { generateBillForBooking };
