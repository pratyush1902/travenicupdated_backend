const fs = require('fs');
const path = require('path');

const filePath = path.resolve(__dirname, '../src/controllers/ai.controller.js');

if (!fs.existsSync(filePath)) {
  console.error('File not found:', filePath);
  process.exit(1);
}

let content = fs.readFileSync(filePath, 'utf8');

// Replacement 1
const target1 = `      for (const [slot, spotsList] of Object.entries(dayData.slots)) {`;
const replacement1 = `      for (const [slot, spotsList] of Object.entries(dayData.slots || {})) {`;

// Replacement 2
const target2 = `        for (const spotsList of Object.values(dayData.slots)) {`;
const replacement2 = `        for (const spotsList of Object.values(dayData.slots || {})) {`;

// Replacement 3
const target3 = `        for (const [slot, spotsList] of Object.entries(dayData.slots)) {`;
const replacement3 = `        for (const [slot, spotsList] of Object.entries(dayData.slots || {})) {`;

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

if (content.includes(target3)) {
  content = content.replace(target3, replacement3);
  console.log('Target 3 matched!');
  updated = true;
} else {
  const target3_rn = target3.replace(/\n/g, '\r\n');
  if (content.includes(target3_rn)) {
    content = content.replace(target3_rn, replacement3.replace(/\n/g, '\r\n'));
    console.log('Target 3 (rn) matched!');
    updated = true;
  }
}

if (updated) {
  fs.writeFileSync(filePath, content, 'utf8');
  console.log('✅ Backend file patched successfully!');
} else {
  console.error('❌ No backend changes made.');
  process.exit(1);
}
