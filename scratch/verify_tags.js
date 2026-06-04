const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '../../travenic-frontend/src/app/(dashboard)/dashboard/create/page.tsx');
const content = fs.readFileSync(filePath, 'utf8');

const lines = content.split('\n');
const stack = [];

// Start parsing from return statement
let parsing = false;

lines.forEach((line, idx) => {
  const lineNum = idx + 1;
  
  if (lineNum < 437) return; // Skip before return statement
  
  // Clean comments and string literals to avoid false matches
  let cleanLine = line.replace(/\{\/\*.*?\*\/\}/g, ''); // GFM Comments
  cleanLine = cleanLine.replace(/\/\/.*$/, ''); // JS Comments
  
  const regex = /<\/?([a-zA-Z0-9_\:\-]+)(?:\s+[^>]*?)?\/?>/g;
  let match;
  while ((match = regex.exec(cleanLine)) !== null) {
    const fullTag = match[0];
    const tagName = match[1];
    
    // Skip self-closing tags
    if (fullTag.endsWith('/>')) {
      continue;
    }
    
    // Skip typescript types inside map/flatMap (e.g. [string, any[]])
    if (fullTag.includes('[') || fullTag.includes(']')) {
      continue;
    }
    
    if (fullTag.startsWith('</')) {
      // Closing tag
      if (stack.length === 0) {
        console.log(`[Line ${lineNum}] Unexpected closing tag: ${fullTag}`);
      } else {
        const last = stack.pop();
        if (last.name !== tagName) {
          console.log(`[Line ${lineNum}] Tag mismatch: closed ${fullTag} but expected closing for <${last.name}> from Line ${last.line}`);
          // Put it back to keep tracking
          stack.push(last);
        }
      }
    } else {
      // Opening tag
      stack.push({ name: tagName, line: lineNum });
    }
  }
});

console.log('\n--- Remaining Open Tags in Stack ---');
stack.forEach(t => {
  console.log(`<${t.name}> opened at Line ${t.line}`);
});
