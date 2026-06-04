const fs = require('fs');
const path = require('path');

const filePath = path.resolve(__dirname, '../../travenic-frontend/src/services/ai.service.ts');

if (!fs.existsSync(filePath)) {
  console.error('File not found:', filePath);
  process.exit(1);
}

let content = fs.readFileSync(filePath, 'utf8');

const target = `  // Save itinerary
  async saveItinerary(tripId: string, itinerary: AIDay[]): Promise<any> {
    const response = await api.post("/ai/save-itinerary", { tripId, itinerary });
    return response.data;
  }
}`;

const replacement = `  // Save itinerary
  async saveItinerary(tripId: string, itinerary: AIDay[]): Promise<any> {
    const response = await api.post("/ai/save-itinerary", { tripId, itinerary });
    return response.data;
  }

  // Ask doubt about a spot or activity
  async askDoubt(itemId: string, itemType: "spot" | "activity", message: string, history?: Array<{ sender: "user" | "ai"; text: string }>): Promise<{ answer: string }> {
    const response = await api.post<{ answer: string }>("/ai/ask-doubt", { itemId, itemType, message, history });
    return response.data;
  }
}`;

let updated = false;

if (content.includes(target)) {
  content = content.replace(target, replacement);
  console.log('Matched target!');
  updated = true;
} else {
  const target_rn = target.replace(/\n/g, '\r\n');
  if (content.includes(target_rn)) {
    content = content.replace(target_rn, replacement.replace(/\n/g, '\r\n'));
    console.log('Matched target (rn)!');
    updated = true;
  } else {
    console.error('Target not found in ai.service.ts');
    process.exit(1);
  }
}

if (updated) {
  fs.writeFileSync(filePath, content, 'utf8');
  console.log('✅ ai.service.ts patched successfully!');
}
