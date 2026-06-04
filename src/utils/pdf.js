const PDFDocument = require('pdfkit');

/**
 * Generates a premium booking PDF receipt
 */
function generateBookingPDF(booking, res) {
  const doc = new PDFDocument({
    margin: 50,
    size: 'A4',
  });

  // Header - Brand Section
  doc
    .fillColor('#10b981')
    .fontSize(32)
    .text('TRAVENIC', 50, 50, { characterSpacing: 2 })
    .fontSize(10)
    .fillColor('#64748b')
    .text('ELEVATING YOUR JOURNEY', 50, 85)
    .moveDown();

  // Draw a sleek line
  doc
    .strokeColor('#e2e8f0')
    .lineWidth(1)
    .moveTo(50, 110)
    .lineTo(545, 110)
    .stroke();

  // Booking Info Section
  doc
    .fillColor('#1e293b')
    .fontSize(20)
    .text('Booking Receipt', 50, 140, { weight: 'bold' })
    .moveDown();

  const detailsY = 180;
  doc
    .fontSize(10)
    .fillColor('#94a3b8')
    .text('BOOKING REFERENCE', 50, detailsY)
    .fillColor('#1e293b')
    .fontSize(12)
    .text(`#${booking.bookingRef || booking.id.substring(0, 8).toUpperCase()}`, 50, detailsY + 15)
    
    .fillColor('#94a3b8')
    .fontSize(10)
    .text('DATE ISSUED', 250, detailsY)
    .fillColor('#1e293b')
    .fontSize(12)
    .text(new Date().toLocaleDateString(), 250, detailsY + 15)
    
    .fillColor('#94a3b8')
    .fontSize(10)
    .text('TRANSACTION ID', 400, detailsY)
    .fillColor('#1e293b')
    .fontSize(12)
    .text(booking.razorpayPaymentId || booking.payment?.razorpayPaymentId || 'N/A', 400, detailsY + 15);

  // Table Header
  const tableY = 240;
  doc
    .rect(50, tableY, 495, 30)
    .fill('#f8fafc');
  
  doc
    .fillColor('#64748b')
    .fontSize(10)
    .text('DESCRIPTION', 70, tableY + 10)
    .text('TRAVELERS', 350, tableY + 10)
    .text('AMOUNT', 480, tableY + 10);

  // Table Row
  const rowY = tableY + 45;
  const description = booking.activity?.name 
    || booking.tripTransport?.listing?.vehicleModel?.name 
    || booking.trip?.title 
    || 'Travel Experience';
  
  doc
    .fillColor('#1e293b')
    .fontSize(12)
    .text(description, 70, rowY)
    .fontSize(11)
    .text(`${booking.numberOfPersons}`, 350, rowY)
    .text(`INR ${booking.totalAmount.toLocaleString()}`, 480, rowY);

  // Summary Section
  const summaryY = 400;
  doc
    .strokeColor('#e2e8f0')
    .moveTo(350, summaryY)
    .lineTo(545, summaryY)
    .stroke();

  doc
    .fillColor('#64748b')
    .fontSize(12)
    .text('TOTAL PAID', 350, summaryY + 15)
    .fillColor('#10b981')
    .fontSize(24)
    .text(`INR ${booking.totalAmount.toLocaleString()}`, 350, summaryY + 35, { weight: 'bold' });

  // Refund Section
  if (booking.status === 'REFUNDED' || booking.status === 'REFUND_PROCESSING' || booking.status === 'CANCELLED') {
    const refundY = summaryY + 80;
    doc
      .fillColor('#ef4444')
      .fontSize(14)
      .text(`STATUS: ${booking.status}`, 50, refundY)
      .fontSize(12);

    if (booking.refundAmount) {
      doc.text(`Refunded Amount: INR ${booking.refundAmount.toLocaleString()}`, 50, refundY + 20);
      if (booking.refundId) {
        doc.text(`Refund Reference: ${booking.refundId}`, 50, refundY + 35);
      }
    }
  }

  // Footer
  doc
    .fillColor('#94a3b8')
    .fontSize(10)
    .text('Thank you for booking with Travenic. We hope you have an incredible trip!', 50, 700, { align: 'center', width: 495 })
    .text('travenic.com | support@travenic.com', 50, 715, { align: 'center', width: 495 });

  // Finalize the PDF and send it to the response
  doc.pipe(res);
  doc.end();
}

module.exports = { generateBookingPDF };
