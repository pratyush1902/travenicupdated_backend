const fs = require('fs');
const path = require('path');

const filePath = path.resolve(__dirname, '../../travenic-frontend/src/app/(dashboard)/dashboard/create/page.tsx');

if (!fs.existsSync(filePath)) {
  console.error('File not found:', filePath);
  process.exit(1);
}

let content = fs.readFileSync(filePath, 'utf8');
const lines = content.split(/\r?\n/);

let targetIndex = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes('day.travelNote && (')) {
    targetIndex = i;
    break;
  }
}

if (targetIndex === -1) {
  console.error('❌ Could not find line with day.travelNote && (');
  process.exit(1);
}

console.log(`Found target line at index ${targetIndex}:`, lines[targetIndex]);

// We expect the block to be 5 lines:
// line 0: {day.travelNote && (
// line 1:   <div className="...
// line 2:     🚗 {day.travelNote}
// line 3:   </div>
// line 4: )}

// Let's get the indentation from the target line
const indent = lines[targetIndex].match(/^\s*/)[0];

const newBlock = [
  `${indent}{day.travelNote && (`,
  `${indent}  <div className="text-[10px] font-bold text-amber-600 bg-amber-50 dark:bg-amber-950/30 px-3 py-1.5 rounded-lg mb-3 border border-amber-200 dark:border-amber-800">`,
  `${indent}    <div className="flex items-start gap-1.5">`,
  `${indent}      <span className="text-xs">🚗</span>`,
  `${indent}      <div className="flex-1">`,
  `${indent}        {typeof day.travelNote === 'object' ? (`,
  `${indent}          <div className="space-y-0.5">`,
  `${indent}            {day.travelNote.travelDistance && <div><span className="font-extrabold uppercase text-[9px] tracking-wider mr-1">[Distance]:</span>{day.travelNote.travelDistance}</div>}`,
  `${indent}            {day.travelNote.estimatedTravelTime && <div><span className="font-extrabold uppercase text-[9px] tracking-wider mr-1">[Time]:</span>{day.travelNote.estimatedTravelTime}</div>}`,
  `${indent}            {day.travelNote.recommendedDepartureTime && <div><span className="font-extrabold uppercase text-[9px] tracking-wider mr-1">[Departure]:</span>{day.travelNote.recommendedDepartureTime}</div>}`,
  `${indent}            {day.travelNote.recommendedStops && Array.isArray(day.travelNote.recommendedStops) && day.travelNote.recommendedStops.length > 0 && (`,
  `${indent}              <div className="mt-1">`,
  `${indent}                <div className="font-extrabold uppercase text-[9px] tracking-wider">[Recommended Stops]:</div>`,
  `${indent}                <ul className="list-disc pl-4 mt-0.5 space-y-0.5 font-medium text-[9.5px] text-amber-700/90 dark:text-amber-400/90">`,
  `${indent}                  {day.travelNote.recommendedStops.map((stop, sIdx) => (`,
  `${indent}                    <li key={sIdx}>`,
  `${indent}                      {typeof stop === 'string' ? stop : \`\${stop.spotName || stop.name || ''}\${stop.reason ? \`: \${stop.reason}\` : ''}\`}`,
  `${indent}                    </li>`,
  `${indent}                  ))}`,
  `${indent}                </ul>`,
  `${indent}              </div>`,
  `${indent}            )}`,
  `${indent}          </div>`,
  `${indent}        ) : (`,
  `${indent}          String(day.travelNote)`,
  `${indent}        )}`,
  `${indent}      </div>`,
  `${indent}    </div>`,
  `${indent}  </div>`,
  `${indent})}`
];

// Replace the 5 lines with our new block
lines.splice(targetIndex, 5, ...newBlock);

fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
console.log('✅ File patched successfully using line replacement!');
