const fs = require('fs');
const path = require('path');

const filePath = path.resolve(__dirname, '../src/routes/ai.routes.js');

if (!fs.existsSync(filePath)) {
  console.error('File not found:', filePath);
  process.exit(1);
}

let content = fs.readFileSync(filePath, 'utf8');

const target1 = `const { generateItinerary, streamItinerary, saveItinerary } = require('../controllers/ai.controller');`;
const replacement1 = `const { generateItinerary, streamItinerary, saveItinerary, askDoubt } = require('../controllers/ai.controller');`;

const target2 = `// POST /ai/save-itinerary
router.post('/save-itinerary', saveItinerary);`;

const replacement2 = `// POST /ai/save-itinerary
router.post('/save-itinerary', saveItinerary);

// POST /ai/ask-doubt
router.post('/ask-doubt', askDoubt);`;

let updated = false;

if (content.includes(target1)) {
  content = content.replace(target1, replacement1);
  console.log('Target 1 matched!');
  updated = true;
} else {
  const target1_rn = target1.replace(/\n/g, '\r\n');
  if (content.includes(target1_rn)) {
    content = content.replace(target1_rn, replacement1.replace(/\n/g, '\r\n'));
    console.log('Target 1 (rn) matched!');
    updated = true;
  }
}

if (content.includes(target2)) {
  content = content.replace(target2, replacement2);
  console.log('Target 2 matched!');
  updated = true;
} else {
  const target2_rn = target2.replace(/\n/g, '\r\n');
  if (content.includes(target2_rn)) {
    content = content.replace(target2_rn, replacement2.replace(/\n/g, '\r\n'));
    console.log('Target 2 (rn) matched!');
    updated = true;
  }
}

if (updated) {
  fs.writeFileSync(filePath, content, 'utf8');
  console.log('✅ ai.routes.js patched successfully!');
} else {
  console.error('❌ No changes made.');
  process.exit(1);
}
