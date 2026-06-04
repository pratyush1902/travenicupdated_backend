require('dotenv').config();
const { getVirtualGuideAdvice } = require('../src/services/ai.service');
const { sendWhatsAppMessage } = require('../src/services/whatsapp.service');
const { sendItineraryNotificationEmail } = require('../src/utils/email');

async function main() {
  console.log('========================================================');
  console.log('🚀 TRAVENIC OUT-OF-THE-BOX LOCAL FRIEND GUIDE & NOTIFICATION TESTER');
  console.log('========================================================\n');

  // Parse arguments if any
  const emailArgIdx = process.argv.indexOf('--email');
  const email = emailArgIdx !== -1 ? process.argv[emailArgIdx + 1] : 'test-traveler@travenic.com';
  
  const phoneArgIdx = process.argv.indexOf('--phone');
  const phone = phoneArgIdx !== -1 ? process.argv[phoneArgIdx + 1] : '+919876543210';

  console.log(`✉️ Target Email: ${email}`);
  console.log(`📱 Target Phone: ${phone}\n`);

  const testSpots = [
    { name: 'Umiam Lake', desc: 'A beautiful reservoir in the hills, popular for boating and scenic picnics.' },
    { name: 'Amer Fort', desc: 'A majestic fort located high on a hill, known for its artistic Hindu style elements.' },
    { name: 'Double Decker Living Root Bridge', desc: 'A spectacular double-decker bridge handcrafted from living roots.' }
  ];

  console.log('🧠 Querying AI Local Friend Guide for test spots...\n');

  for (const spot of testSpots) {
    console.log(`--------------------------------------------------------`);
    console.log(`📍 Spot: ${spot.name}`);
    console.log(`📝 Description: ${spot.desc}`);
    console.log(`🤖 Generative Querying...`);
    
    try {
      const aiData = await getVirtualGuideAdvice({
        spotName: spot.name,
        spotDescription: spot.desc,
        travelerCount: 2,
        travelStyle: 'Balanced'
      });

      console.log(`\n💚 AI Local Friend Advice:`);
      console.log(`   "${aiData.advice}"`);
      console.log(`\n🎒 AI Packing Tip:`);
      console.log(`   "${aiData.packingTip}"`);

      // Construct message
      const message = `📍 Travenic Local Guide: Hey! Your visit to "${spot.name}" starts soon. ${aiData.advice} 🎒 Pack: ${aiData.packingTip}`;

      console.log('\n💬 [WhatsApp Mock Delivery]');
      await sendWhatsAppMessage(phone, message);

      console.log('\n📧 [Email Delivery via Nodemailer]');
      await sendItineraryNotificationEmail(email, {
        title: spot.name,
        time: '10:30 AM',
        type: 'SPOT',
        description: aiData.advice
      });

    } catch (err) {
      console.error(`❌ Error testing spot ${spot.name}:`, err.message);
    }
    console.log(`--------------------------------------------------------\n`);
  }

  console.log('========================================================');
  console.log('✅ Testing Complete!');
  console.log('========================================================');
}

main().catch(console.error);
