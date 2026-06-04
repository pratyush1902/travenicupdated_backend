const fs = require('fs');
const path = require('path');

const filePath = path.resolve(__dirname, '../src/controllers/ai.controller.js');

if (!fs.existsSync(filePath)) {
  console.error('File not found:', filePath);
  process.exit(1);
}

let content = fs.readFileSync(filePath, 'utf8');

const target = `module.exports = {
  generateItinerary,
  streamItinerary,
  saveItinerary,
};`;

const replacement = `async function askDoubt(req, res) {
  try {
    const { itemId, itemType, message, history } = req.body;

    if (!itemId || !itemType || !message) {
      return res.status(400).json({ error: 'Missing required fields: itemId, itemType, message.' });
    }

    const { callGroq } = require('../services/ai.service');

    let systemPrompt = '';

    if (itemType === 'spot') {
      const spot = await prisma.travelSpot.findUnique({
        where: { id: itemId },
        include: { destination: true, activities: true }
      });

      if (!spot) {
        return res.status(404).json({ error: 'Spot not found.' });
      }

      systemPrompt = \`You are a street-smart local guide and backpacker friend.
Your goal is to answer the user's questions or doubts about the travel spot: "\${spot.name}".

Context details of the spot:
- Description: \${spot.description || "N/A"}
- Location: \${spot.destination?.name || "N/A"}, India
- Entry Fee: ₹\${spot.entryFee || "Free"}
- Opening Hours: \${spot.openingTime ? \`\${spot.openingTime} - \${spot.closingTime}\` : "Open 24/7"}
- Best months to visit: \${spot.bestMonths || "N/A"}
- Visit Duration: \${spot.visitDurationMinutes} mins
- Difficulty Level: \${spot.difficultyLevel || "easy"}
- Physical Effort: \${spot.physicalEffort}/10, Mental Effort: \${spot.mentalEffort}/10
- Local Transport Info: \${spot.localTransportInfo || "N/A"}
- Travel Tips: \${spot.travelTips || "N/A"}
- Money Saving Tip: \${spot.moneySavingTip || "N/A"}
- Scam Warning: \${spot.scamWarning || "None reported"}
- Activities available: \${spot.activities?.map(a => \`\${a.name} (Price: ₹\${a.price})\`).join(', ') || "None"}

Rules:
1. Be extremely helpful, friendly, and street-smart. Talk like an experienced backpacker friend.
2. Rely strictly on the context provided above. If they ask a question that is not covered by the context, use your general knowledge of the area but make it clear that it's a general tip.
3. Keep your answers clear, concise, and structured. Use bullet points if listing steps or tips.
4. Try to keep answers under 4 sentences unless a detailed explanation is requested.
5. You MUST respond ONLY with a valid JSON object containing a single key "answer" whose value is your text response. Do not wrap it in markdown block. Example: { "answer": "Yes, it is open..." }\`;

    } else if (itemType === 'activity') {
      const activity = await prisma.activity.findUnique({
        where: { id: itemId },
        include: {
          travelSpot: {
            include: { destination: true }
          }
        }
      });

      if (!activity) {
        return res.status(404).json({ error: 'Activity not found.' });
      }

      systemPrompt = \`You are a street-smart local guide and backpacker friend.
Your goal is to answer the user's questions or doubts about the activity: "\${activity.name}".

Context details of the activity:
- Description: \${activity.description || "N/A"}
- Price per person: ₹\${activity.price || "N/A"}
- Duration: \${activity.durationMinutes} mins
- Difficulty: \${activity.difficulty || "Moderate"}
- Location: Located at "\${activity.travelSpot?.name || "N/A"}" in \${activity.travelSpot?.destination?.name || "N/A"}
- Booking status: \${activity.isBookable ? "Bookable through Travenic" : "Not bookable directly"}
- Parent Spot Travel Tips: \${activity.travelSpot?.travelTips || "N/A"}
- Parent Spot Scam Warning: \${activity.travelSpot?.scamWarning || "None reported"}

Rules:
1. Be extremely helpful, friendly, and street-smart. Talk like an experienced backpacker friend.
2. Rely strictly on the context provided. Use general knowledge only when context is missing, specifying it's general advice.
3. Keep answers clear, concise, and under 4 sentences unless a detailed explanation is requested.
4. You MUST respond ONLY with a valid JSON object containing a single key "answer" whose value is your text response. Do not wrap it in markdown block. Example: { "answer": "Yes, it is open..." }\`;

    } else {
      return res.status(400).json({ error: 'Invalid itemType. Must be "spot" or "activity".' });
    }

    const messages = [
      { role: 'system', content: systemPrompt }
    ];

    if (Array.isArray(history)) {
      history.forEach(msg => {
        messages.push({
          role: msg.sender === 'user' ? 'user' : 'assistant',
          content: msg.text
        });
      });
    }

    messages.push({ role: 'user', content: message });

    const result = await callGroq(messages, { userId: req.user?.userId });
    
    return res.status(200).json({
      answer: result.content?.answer || 'Sorry, I couldn\\\'t process that question.'
    });

  } catch (error) {
    logger.error('askDoubt error:', error);
    return res.status(500).json({ error: error.message || 'Internal server error.' });
  }
}

module.exports = {
  generateItinerary,
  streamItinerary,
  saveItinerary,
  askDoubt,
};`;

if (content.includes(target)) {
  content = content.replace(target, replacement);
  fs.writeFileSync(filePath, content, 'utf8');
  console.log('✅ ai.controller.js patched successfully!');
} else {
  // try with rn
  const target_rn = target.replace(/\n/g, '\r\n');
  if (content.includes(target_rn)) {
    content = content.replace(target_rn, replacement.replace(/\n/g, '\r\n'));
    fs.writeFileSync(filePath, content, 'utf8');
    console.log('✅ ai.controller.js (rn) patched successfully!');
  } else {
    console.error('Target not found in ai.controller.js');
    process.exit(1);
  }
}
