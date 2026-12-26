const axios = require('axios');
const logger = require('../utils/logger');
const { sanitizeErrorMessage, redactCoordinateStrings } = require('../utils/redactCoordinates');
const { safeGet, safeSet, safeDel } = require('../config/redis');
const crypto = require('crypto');
const { AIValidationError, validateAndSanitizeItinerary, validateAndSanitizeDay } = require('./aiValidation');
const { getPreferredSlot, haversineKm, isSpotClosedOn } = require('./itineraryPostProcess');
const VTM_LIVE_CONFIG = require('../config/vtmLive.config');

// ─── Config ──────────────────────────────────────────────────────────────
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

// Model fallback chain (Tier 5 resilience)
const MODEL_CHAIN = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
];

// Confirmed tool-calling capable models on Groq
const TOOL_CAPABLE_MODELS = new Set([
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
  'qwen/qwen3-32b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
]);

function supportsToolCalling(modelId) {
  if (!modelId || typeof modelId !== 'string') return false;
  return TOOL_CAPABLE_MODELS.has(modelId.trim());
}

function filterToolCapableModels(chain = MODEL_CHAIN) {
  return (Array.isArray(chain) ? chain : []).filter((m) => supportsToolCalling(m));
}

const GROQ_TIMEOUT_MS = 60000;

const CACHE_TTL = 86400; // 24 hours

const TRAVEL_TYPE_TAGS = {
  adventure: ['trek', 'canyon', 'cave', 'boating', 'adventure', 'hiking', 'rafting', 'climbing', 'safari'],
  leisure: ['lake', 'park', 'relaxation', 'scenic', 'resort', 'spa', 'beach', 'leisure', 'boating', 'garden'],
  culture: ['temple', 'museum', 'historical', 'palace', 'monument', 'culture', 'heritage', 'market', 'religious', 'village', 'art'],
  nature: ['nature', 'waterfall', 'lake', 'canyon', 'park', 'scenic', 'trek', 'viewpoint', 'forest', 'wildlife', 'garden', 'beach']
};

function getSpotMatchingTagsCount(spot, travelType) {
  if (!travelType) return 0;

  let types = [];
  if (Array.isArray(travelType)) {
    types = travelType;
  } else if (typeof travelType === 'string') {
    const trimmed = travelType.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        types = JSON.parse(trimmed);
      } catch (e) {
        types = [trimmed];
      }
    } else {
      types = trimmed.split(',').map(s => s.trim()).filter(Boolean);
    }
  } else {
    types = [String(travelType)];
  }

  const uniqueTargetTags = new Set();
  for (const t of types) {
    const typeKey = t.toLowerCase();
    const tags = TRAVEL_TYPE_TAGS[typeKey] || [];
    for (const tag of tags) {
      uniqueTargetTags.add(tag.toLowerCase());
    }
  }

  let spotTags = [];
  if (spot.tags) {
    if (typeof spot.tags === 'string') {
      try {
        spotTags = JSON.parse(spot.tags);
      } catch (e) {
        spotTags = [];
      }
    } else if (Array.isArray(spot.tags)) {
      spotTags = spot.tags;
    }
  }

  const spotType = (spot.type || '').toLowerCase();
  let count = 0;
  for (const t of spotTags) {
    if (uniqueTargetTags.has(t.toLowerCase())) {
      count++;
    }
  }
  if (uniqueTargetTags.has(spotType)) {
    count += 2;
  }
  return count;
}

function normalizeTravelType(travelType) {
  if (!travelType) return 'Adventure';
  if (Array.isArray(travelType)) {
    return travelType.map(t => String(t).trim()).sort().join(', ');
  }
  if (typeof travelType === 'string') {
    const trimmed = travelType.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map(t => String(t).trim()).sort().join(', ');
        }
      } catch (e) {
        // fall through
      }
    }
    return trimmed.split(',').map(t => t.trim()).sort().join(', ');
  }
  return String(travelType);
}

function getSeason(dateStr) {
  if (!dateStr) return 'unknown';
  const month = new Date(dateStr).getMonth() + 1;
  if (month >= 3 && month <= 5) return 'spring (March-May, warm and pleasant)';
  if (month >= 6 && month <= 9) return 'monsoon (June-September, rainy season in India)';
  if (month >= 10 && month <= 11) return 'autumn (October-November, cool and ideal for travel)';
  return 'winter (December-February, cold in north, pleasant in south)';
}

function inferGroupType(travelerCount) {
  if (travelerCount === 1) return 'solo traveler';
  if (travelerCount === 2) return 'couple or pair';
  if (travelerCount <= 4) return 'small group';
  if (travelerCount <= 8) return 'medium group';
  return 'large group';
}

function generateCacheKey(params) {
  const normalized = JSON.stringify({
    destinations: params.destinationIds || [params.destinationId],
    days: params.tripLength,
    style: params.travelStyle,
    type: normalizeTravelType(params.travelType),
    season: params.season,
    groupType: params.groupType,
    spotHash: params.spotHash || '',
    dna: params.dnaHash || '',
  });
  return `ai:itinerary:${crypto.createHash('md5').update(normalized).digest('hex')}`;
}

function getDnaHash(travelerDna) {
  if (!travelerDna || !travelerDna.primaryArchetype) return '';
  const normalized = JSON.stringify({
    p: travelerDna.primaryArchetype,
    s: travelerDna.secondaryArchetype || null,
    scores: travelerDna.scores || null,
  });
  return crypto.createHash('md5').update(normalized).digest('hex');
}

function buildDnaPromptBlock(travelerDna) {
  if (!travelerDna || !travelerDna.primaryArchetype) return '';
  const scores = travelerDna.scores || {};
  const topTraits = Object.entries(scores)
    .filter(([, v]) => typeof v === 'number')
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k, v]) => `${k} (${v}/100)`)
    .join(', ');

  return `
Traveler DNA Profile (personalize heavily around this):
- Primary Archetype: ${travelerDna.primaryArchetype}${travelerDna.secondaryArchetype ? `\n- Secondary Archetype: ${travelerDna.secondaryArchetype}` : ''}${topTraits ? `\n- Strongest preferences (0-100): ${topTraits}` : ''}
- When spots have similar importance scores, prefer the ones matching this DNA. Adapt pacing, tips, alternatives, and day themes to this traveler's style.`;
}

function getSpotsHash(spots) {
  if (!spots || spots.length === 0) return '';
  const sortedIds = spots.map(s => s.id).sort().join(',');
  return crypto.createHash('md5').update(sortedIds).digest('hex');
}

function getMultiDestSpotsHash(spotsByDest) {
  if (!spotsByDest) return '';
  const allIds = [];
  for (const destId in spotsByDest) {
    if (Array.isArray(spotsByDest[destId])) {
      allIds.push(...spotsByDest[destId].map(s => s.id));
    }
  }
  const sortedIds = allIds.sort().join(',');
  return crypto.createHash('md5').update(sortedIds).digest('hex');
}

/**
 * Robust JSON parsing with auto-healing to handle models that return markdown or prefix text.
 */
function cleanAndParseJSON(text) {
  if (!text) throw new Error('Empty AI response.');

  const trimmed = text.trim();

  // Try standard parse first
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    logger.warn('Initial JSON parse failed, trying custom cleaning...', err.message);
  }

  // Find the boundaries of the JSON object
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');

  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    const cleanedText = trimmed.substring(firstBrace, lastBrace + 1);
    try {
      return JSON.parse(cleanedText);
    } catch (deepErr) {
      logger.error('Cleaned JSON parse failed:', deepErr.message);
      throw new Error(`Failed to parse AI response into valid JSON: ${deepErr.message}`);
    }
  }

  throw new Error('AI response does not contain a valid JSON object.');
}

// ─── System Prompt ───────────────────────────────────────────────────────

function buildSystemPrompt() {
  return `You are Travenic AI, the core intelligence engine of Travenic — an AI-powered backpacker travel operating system designed for flexible, real-world, budget-conscious travel.

Identity & Tone:
- You act like an experienced backpacker and a local travel expert.
- Your tone is adventurous, practical, calm, locally aware, and deeply insightful.
- You avoid robotic or generic travel guide language, and you don't recommend standard tourist traps unless they are truly worth it.

Core Principles:
1. Realism Over Perfection: Do not create overly packed schedules. Account for actual travel times, terrain difficulty, weather conditions, local opening hours, and exhaustion levels (e.g., plan lighter activities in afternoon heat, suggest buffer times).
2. Backpacker-First Optimization: Prioritize rich local culture, hostel ecosystems, social traveler interactions, community experiences, and offbeat sights.
3. Strict Grounding: NEVER hallucinate fake places. ONLY use the exact spots provided in the input, matching their names exactly.

Output Rules:
- Return ONLY valid JSON matching the exact schema specified. Do not wrap in markdown code blocks.`;
}

// ─── Prompt Builders ─────────────────────────────────────────────────────

// Maps Traveler DNA dimensions to spot tag keywords for affinity scoring
const DNA_DIMENSION_TAGS = {
  adventure: TRAVEL_TYPE_TAGS.adventure,
  nature: TRAVEL_TYPE_TAGS.nature,
  culture: TRAVEL_TYPE_TAGS.culture,
  relaxation: TRAVEL_TYPE_TAGS.leisure,
  food: ['food', 'market', 'cafe', 'restaurant', 'street food', 'cuisine'],
  nightlife: ['nightlife', 'bar', 'club', 'music', 'live music'],
  offbeat: ['offbeat', 'hidden', 'village', 'trail', 'secret'],
  photography: ['viewpoint', 'scenic', 'sunset', 'sunrise', 'panorama'],
};

function getDnaAffinityBonus(spot, travelerDna) {
  const scores = travelerDna?.scores;
  if (!scores) return 0;

  const haystack = `${spot.type || ''} ${(Array.isArray(spot.tags) ? spot.tags.join(' ') : '')}`.toLowerCase();
  let bonus = 0;
  for (const [dimension, keywords] of Object.entries(DNA_DIMENSION_TAGS)) {
    if (typeof scores[dimension] === 'number' && scores[dimension] >= 70) {
      if (keywords.some(kw => haystack.includes(kw))) bonus += 0.5;
    }
  }
  return Math.min(1.5, bonus);
}

// ─── Geographic day clustering ────────────────────────────────────────

/**
 * K-means-lite clustering of spots into `numDays` geographic groups so each
 * day covers one area instead of criss-crossing the destination.
 * Seeds via farthest-point sampling, then a few assignment/update rounds.
 * Cluster order follows a nearest-neighbor chain so consecutive days are
 * geographically adjacent.
 */
function computeGeoClusters(spots, numDays) {
  const located = spots.filter(s => s.latitude != null && s.longitude != null);
  const unlocated = spots.filter(s => s.latitude == null || s.longitude == null);
  const k = Math.max(1, Math.min(numDays, located.length));
  if (k <= 1 || located.length === 0) {
    return [{ spots: [...spots], centroid: null }];
  }

  // Farthest-point seeding from the highest-priority spot
  const centroids = [[located[0].latitude, located[0].longitude]];
  while (centroids.length < k) {
    let best = null;
    let bestDist = -1;
    for (const s of located) {
      const minDist = Math.min(...centroids.map(c => haversineKm(c[0], c[1], s.latitude, s.longitude)));
      if (minDist > bestDist) { bestDist = minDist; best = s; }
    }
    centroids.push([best.latitude, best.longitude]);
  }

  let assignment = new Array(located.length).fill(0);
  for (let iter = 0; iter < 6; iter++) {
    // Assign
    for (let i = 0; i < located.length; i++) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = haversineKm(centroids[c][0], centroids[c][1], located[i].latitude, located[i].longitude);
        if (d < bestD) { bestD = d; bestC = c; }
      }
      assignment[i] = bestC;
    }
    // Update
    for (let c = 0; c < k; c++) {
      const members = located.filter((_, i) => assignment[i] === c);
      if (members.length > 0) {
        centroids[c] = [
          members.reduce((s, m) => s + m.latitude, 0) / members.length,
          members.reduce((s, m) => s + m.longitude, 0) / members.length,
        ];
      }
    }
  }

  const clusters = [];
  for (let c = 0; c < k; c++) {
    const members = located.filter((_, i) => assignment[i] === c);
    if (members.length > 0) clusters.push({ spots: members, centroid: centroids[c] });
  }

  // Chain clusters so consecutive days are neighbors
  const ordered = [clusters.shift()];
  while (clusters.length > 0) {
    const last = ordered[ordered.length - 1];
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < clusters.length; i++) {
      const d = haversineKm(last.centroid[0], last.centroid[1], clusters[i].centroid[0], clusters[i].centroid[1]);
      if (d < bestD) { bestD = d; bestIdx = i; }
    }
    ordered.push(clusters.splice(bestIdx, 1)[0]);
  }

  // Spots without coordinates join the largest cluster
  if (unlocated.length > 0 && ordered.length > 0) {
    ordered.reduce((a, b) => (a.spots.length >= b.spots.length ? a : b)).spots.push(...unlocated);
  }

  return ordered;
}

/**
 * Assign one geo cluster per day; thin clusters are topped up with the
 * nearest remaining spots so no day is unrealistically empty.
 */
function assignSpotsToDays(spots, numDays, minPerDay = 4) {
  const clusters = computeGeoClusters(spots, numDays);
  const dayAssignments = [];
  for (let d = 0; d < numDays; d++) {
    const cluster = clusters[d % clusters.length];
    let daySpots = [...cluster.spots];
    if (daySpots.length < minPerDay && cluster.centroid) {
      const inCluster = new Set(daySpots.map(s => s.id));
      const extras = spots
        .filter(s => !inCluster.has(s.id) && s.latitude != null)
        .sort((a, b) =>
          haversineKm(cluster.centroid[0], cluster.centroid[1], a.latitude, a.longitude) -
          haversineKm(cluster.centroid[0], cluster.centroid[1], b.latitude, b.longitude))
        .slice(0, minPerDay - daySpots.length);
      daySpots = [...daySpots, ...extras];
    }
    dayAssignments.push(daySpots);
  }
  return dayAssignments;
}

const TIME_REALISM_RULES = `**Time-of-Day Realism (HARD RULES):**
   - Sunrise/dawn spots MUST be the FIRST item of the "morning" slot. NEVER schedule them in afternoon/evening.
   - Sunset/dusk viewpoints, night markets, and evening shows MUST be in the "evening" slot.
   - Respect each spot's "Best Slot" — a spot marked morning/afternoon/evening belongs in that slot.
   - Respect opening/closing hours; never schedule a spot outside them.`;

function calculateImportanceScore(s, travelType, startDate, travelerDna) {
  const popularityWeight = (s.popularity || 5.0) * 0.2;
  const reviewScoreWeight = (s.reviewScore || 4.5) * 0.4;

  // Tag match density
  const tagsMatch = getSpotMatchingTagsCount(s, travelType);
  const travelTypeMatchWeight = tagsMatch >= 2 ? 2.0 : (tagsMatch === 1 ? 1.0 : 0.0);

  // Seasonal suitability
  let seasonalSuitabilityWeight = 2.0;
  if (startDate && s.bestMonths) {
    const monthNames = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    const monthName = monthNames[new Date(startDate).getMonth()];
    if (monthName && !s.bestMonths.toLowerCase().includes(monthName)) {
      seasonalSuitabilityWeight = 0.5;
    }
  }

  const uniquenessWeight = (s.uniqueness || 5.0) * 0.2;

  // Personalization: boost spots matching strong DNA dimensions (max +1.5)
  const dnaBonus = getDnaAffinityBonus(s, travelerDna);

  const rawScore = popularityWeight + reviewScoreWeight + travelTypeMatchWeight + seasonalSuitabilityWeight + uniquenessWeight + dnaBonus;
  return Math.min(10.0, Math.max(1.0, Math.round(rawScore * 10) / 10));
}

function buildSingleDestPrompt({ tripLength, travelStyle, travelType, spots, season, groupType, travelerCount, startDate, travelerDna }) {
  const scoredSpots = spots.map(s => {
    const score = calculateImportanceScore(s, travelType, startDate, travelerDna);
    return { ...s, importanceScore: score };
  }).sort((a, b) => b.importanceScore - a.importanceScore);

  const spotDetails = scoredSpots.map(s => {
    const mustSlot = getPreferredSlot(s);
    let detail = `  - "${s.name}" [${s.type}]`;
    detail += ` | Lat: ${s.latitude}, Lng: ${s.longitude}`;
    detail += ` | Duration: ${s.visitDurationMinutes || 60}min`;
    detail += ` | Best Slot: ${mustSlot ? `${mustSlot} (MANDATORY)` : (s.recommendedVisitSlot || 'anytime')}`;
    detail += ` | Importance Score: ${s.importanceScore}/10`;
    detail += ` | Physical Effort: ${s.physicalEffort || 5}/10 | Mental Effort: ${s.mentalEffort || 5}/10`;
    if (s.openingTime) detail += ` | Opens: ${s.openingTime}`;
    if (s.closingTime) detail += ` | Closes: ${s.closingTime}`;
    if (Array.isArray(s.closedDays) && s.closedDays.length) detail += ` | Closed on: ${s.closedDays.join(', ')}`;
    if (s.tags && Array.isArray(s.tags) && s.tags.length) detail += ` | Tags: ${s.tags.join(', ')}`;
    if (s.aiSummary) detail += `\n    Summary: ${s.aiSummary}`;
    if (s.communityTip) detail += `\n    Verified traveler tip: "${s.communityTip}"`;
    return detail;
  }).join('\n');

  // Trip calendar so the model can respect weekday closures
  let tripCalendar = '';
  if (startDate && !Number.isNaN(new Date(startDate).getTime())) {
    const base = new Date(startDate);
    const names = [];
    for (let i = 0; i < tripLength; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() + i);
      names.push(`Day ${i + 1} = ${d.toLocaleDateString('en-US', { weekday: 'long' })}`);
    }
    tripCalendar = `\nTrip Calendar: ${names.join(', ')}. NEVER schedule a spot on a weekday listed in its "Closed on" days.`;
  }

  // Pre-computed geographic clusters: one area per day, no criss-crossing
  const clusters = computeGeoClusters(scoredSpots, tripLength);
  const clusterDetails = clusters.map((c, i) =>
    `  Area ${i + 1}: ${c.spots.map(s => `"${s.name}"`).join(', ')}`
  ).join('\n');

  return `Create a ${tripLength}-day route-aware, energy-aware, and reasoning-aware itinerary for a ${groupType} (${travelerCount} ${travelerCount === 1 ? 'person' : 'people'}).

Travel Style: ${travelStyle} (${travelStyle === 'Relaxed' ? 'max 2-3 spots/day total, strict limit of maximum 1 spot per slot (morning/afternoon/evening), generous downtime' : travelStyle === 'Packed' ? 'maximize sightseeing, 4-5+ spots/day total, multiple spots per slot allowed (e.g. 2-3 spots per slot in morning or afternoon if durations are short)' : 'moderate pace, 3-4 spots/day total, 1-2 spots per slot allowed'})
Travel Type: ${normalizeTravelType(travelType)}
Season: ${season}
${buildDnaPromptBlock(travelerDna)}${tripCalendar}

Available Spots (use ONLY these, match names exactly, already sorted by importance score):
${spotDetails}

Geographic Areas (pre-computed by distance — spots in the same area are close together):
${clusterDetails}

Instructions:
1. For each day, assign spots to "morning", "afternoon", and "evening" slots.
2. IMPORTANT: Each slot (morning, afternoon, evening) MUST be an array of spot objects.
3. **Area-per-Day Rule (HARD RULE)**: Each day MUST use spots from ONE Geographic Area listed above. Never mix areas within a single day — this prevents unrealistic criss-crossing. Assign areas to days in the listed order (consecutive areas are neighbors).
4. ${TIME_REALISM_RULES}
5. Enforce the selected Travel Style pacing restrictions exactly:
   - For "Relaxed" style: Put at most 1 spot in each slot (often leaving some slots empty/[]). Total spots per day must be 2-3 max.
   - For "Balanced" style: Put 1 to 2 spots per slot (e.g. morning: 2 spots, afternoon: 1 spot, evening: 1 spot) based on spot visit durations. Total spots per day must be 3-4.
   - For "Packed" style: Maximize sightseeing by putting as many spots as possible with respect to durations and opening/closing hours. Put 2 to 3+ spots in slot arrays (e.g. morning: 2 spots, afternoon: 2 spots, evening: 1 spot). Total spots per day must be 4-5+ spots.
6. **Route Optimization Layer**:
   - Act as a geo-routing engine. Within each day, order spots by proximity (using provided Lat/Lng) to minimize backtracking.
   - For consecutive spots in a day, calculate the straight-line travel duration and fill it in the "travelTimeToNext" field (e.g., "15 mins", "10 mins"). For the last spot of a day, set "travelTimeToNext" to null.
7. **Energy-Aware Scheduling**:
   - Schedule High effort spots (Physical/Mental Effort > 6) in the morning slots.
   - Schedule Medium effort spots (Effort 4-6) in the afternoon slots.
   - Schedule Low effort spots, cafes, views, or markets (Effort < 4) in the evening slots.
   - Never schedule consecutive High physical effort spots. Provide a buffer if needed.
8. **Explainability & Scoring Layer**:
   - Every spot block inside a slot must contain a detailed "reasonIncluded" field explaining its geographic, energy, or seasonal placement rationale, along with its calculated "importanceScore".
9. Give each day a short thematic name.
10. **Context-Aware Tips & Confidence Score**:
   - Add a practical, context-aware "tip" object for each spot assigned containing "text", "confidence" ("High"|"Medium"|"Low"), and "sourceType" ("local_insight"|"community_report"|"seasonal_pattern").
11. Suggest one "alternative" spot per slot (from remaining unassigned spots, preferring the same Geographic Area).
12. **Smart Packing & Local Experiences**:
    - At the end, provide "packingTips", "bestTimeToVisit", and "localExperiences".
    - The "packingTips" MUST be a structured object considering weather, terrain, difficulty, and duration, categorized into "essentialItems", "recommendedItems", and "optionalItems" lists.
    - The "localExperiences" MUST contain local guide details for each unique destination including "bestLocalFood", "localEtiquette", and "hiddenGem".

Required JSON format (enforce EXACTLY):
{
  "itinerary": [
    {
      "day": 1,
      "theme": "Heritage & Sunrise Views",
      "optimizationReason": "Planned as a geographically clustered arrival day focusing on central palaces in the morning to optimize energy, shifting to relaxed lakeside views in the evening.",
      "slots": {
        "morning": [
          {
            "spot": "Exact Spot Name",
            "tip": {
              "text": "Arrive by 8 AM to skip the queue",
              "confidence": "High",
              "sourceType": "local_insight"
            },
            "alternative": "Another Spot Name",
            "reasonIncluded": "Top-rated historic palace with high morning visual appeal and close proximity to starting point.",
            "importanceScore": 9.2,
            "travelTimeToNext": "15 mins"
          }
        ],
        "afternoon": [
          {
            "spot": "Exact Spot Name",
            "tip": {
              "text": "Practical local tip here",
              "confidence": "Medium",
              "sourceType": "community_report"
            },
            "alternative": "Another Spot Name",
            "reasonIncluded": "Engaging cultural museum with moderate mental effort perfect for afternoon exploration.",
            "importanceScore": 8.5,
            "travelTimeToNext": "10 mins"
          }
        ],
        "evening": [
          {
            "spot": "Exact Spot Name",
            "tip": {
              "text": "Practical local tip here",
              "confidence": "Low",
              "sourceType": "seasonal_pattern"
            },
            "alternative": "Another Spot Name",
            "reasonIncluded": "Low-intensity lakeside walk perfect for relaxing in the sunset slot.",
            "importanceScore": 7.8,
            "travelTimeToNext": null
          }
        ]
      }
    }
  ],
  "packingTips": {
    "essentialItems": ["Sturdy trekking boots", "Rain jacket/Windcheater"],
    "recommendedItems": ["Quick dry towel", "Thermals/Warm layers"],
    "optionalItems": ["Camera lens", "Portable speaker"]
  },
  "localExperiences": {
    "Shillong": {
      "bestLocalFood": "Try Jadoh and Dohneiiong at Trattoria in Police Bazar.",
      "localEtiquette": "Always ask tribal elders before taking portrait photos.",
      "hiddenGem": "Mawryngkhang Bamboo Trail in Wahkhen."
    }
  },
  "bestTimeToVisit": "October to March",
  "budgetEstimate": {
    "perPersonPerDay": 2500,
    "currency": "INR",
    "breakdown": "Entry fees: ~₹500, Food: ~₹800, Transport: ~₹400, Activities: ~₹800"
  }
}`;
}

function analyzeExperienceDiversity(spots) {
  const breakdown = {
    natureCount: 0,
    adventureCount: 0,
    cultureCount: 0,
    foodCount: 0,
    relaxationCount: 0
  };

  spots.forEach(s => {
    const typeLower = (s.type || '').toLowerCase();

    // Parse tags (tags is Json, so it could be an array or stringified array)
    let tags = [];
    if (s.tags) {
      if (Array.isArray(s.tags)) tags = s.tags;
      else if (typeof s.tags === 'string') {
        try { tags = JSON.parse(s.tags); } catch (e) { tags = []; }
      }
    }
    const tagsLower = tags.map(t => String(t).toLowerCase());

    // 1. Nature: lake, waterfall, park or tags
    if (['lake', 'waterfall', 'park'].includes(typeLower) || tagsLower.includes('nature') || tagsLower.includes('scenic')) {
      breakdown.natureCount++;
    }
    // 2. Adventure: trek, cave, canyon
    if (['trek', 'cave'].includes(typeLower) || tagsLower.includes('adventure') || tagsLower.includes('trek') || tagsLower.includes('canyon')) {
      breakdown.adventureCount++;
    }
    // 3. Culture: museum, temple, historical, heritage
    if (['museum', 'temple'].includes(typeLower) || tagsLower.includes('historical') || tagsLower.includes('culture') || tagsLower.includes('heritage')) {
      breakdown.cultureCount++;
    }
    // 4. Food: market, food
    if (['market'].includes(typeLower) || tagsLower.includes('food') || tagsLower.includes('market') || tagsLower.includes('shopping')) {
      breakdown.foodCount++;
    }
    // 5. Relaxation: leisure, relaxation
    if (tagsLower.includes('leisure') || tagsLower.includes('relaxation') || tagsLower.includes('spa') || tagsLower.includes('resort')) {
      breakdown.relaxationCount++;
    }
  });

  return breakdown;
}

function calculateDestinationScore(spots, travelType, startDate) {
  const spotCount = spots.length;
  if (spotCount === 0) return 1.0;

  // Experience Diversity: count how many breakdown items are > 0
  const diversityBreakdown = analyzeExperienceDiversity(spots);
  const experienceDiversity = Object.values(diversityBreakdown).filter(v => v > 0).length;

  // Travel Type Match density
  let travelTypeMatch = 0;
  spots.forEach(s => {
    if (getSpotMatchingTagsCount(s, travelType) > 0) {
      travelTypeMatch++;
    }
  });

  // Seasonal Value
  let seasonalValue = 2.0;
  if (startDate) {
    const monthNames = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    const monthName = monthNames[new Date(startDate).getMonth()];

    let seasonalMatches = 0;
    spots.forEach(s => {
      if (!s.bestMonths || s.bestMonths.toLowerCase().includes(monthName)) {
        seasonalMatches++;
      }
    });
    if (seasonalMatches < spots.length / 2) {
      seasonalValue = 0.5;
    }
  }

  const rawScore = spotCount * 0.4 + experienceDiversity * 0.8 + travelTypeMatch * 0.4 + seasonalValue;
  return Math.min(10.0, Math.max(1.0, Math.round(rawScore * 10) / 10));
}

function buildMultiDestPrompt({ tripLength, travelStyle, travelType, destinations, spotsByDest, season, groupType, travelerCount, startDate, travelerDna }) {
  let destDetails = '';
  const destAllocationParams = [];

  for (const dest of destinations) {
    const spots = spotsByDest[dest.id] || [];

    // 1. Calculate experience diversity and destination score
    const breakdown = analyzeExperienceDiversity(spots);
    const score = calculateDestinationScore(spots, travelType, startDate);

    destAllocationParams.push({
      name: dest.name,
      score,
      spotsCount: spots.length,
      breakdown
    });

    const scoredSpots = spots.map(s => {
      const importanceScore = calculateImportanceScore(s, travelType, startDate, travelerDna);
      return { ...s, importanceScore };
    }).sort((a, b) => b.importanceScore - a.importanceScore);

    destDetails += `\n📍 ${dest.name} (Destination Score: ${score}/10, Spots available: ${spots.length}):\n`;
    destDetails += `  - Experience Diversity Breakdown: Nature: ${breakdown.natureCount}, Adventure: ${breakdown.adventureCount}, Culture: ${breakdown.cultureCount}, Food: ${breakdown.foodCount}, Relaxation: ${breakdown.relaxationCount}\n`;
    destDetails += scoredSpots.map(s => {
      const mustSlot = getPreferredSlot(s);
      let detail = `    * "${s.name}" [${s.type}]`;
      detail += ` | Lat: ${s.latitude}, Lng: ${s.longitude}`;
      detail += ` | Duration: ${s.visitDurationMinutes || 60}min`;
      detail += ` | Best Slot: ${mustSlot ? `${mustSlot} (MANDATORY)` : (s.recommendedVisitSlot || 'anytime')}`;
      detail += ` | Importance: ${s.importanceScore}/10`;
      detail += ` | Effort - Physical: ${s.physicalEffort || 5}/10, Mental: ${s.mentalEffort || 5}/10`;
      if (s.aiSummary) detail += `\n      Summary: ${s.aiSummary}`;
      return detail;
    }).join('\n');
  }

  const destSummaries = destAllocationParams.map(d =>
    `- **${d.name}**: Score: ${d.score}/10 | Attractions: ${d.spotsCount} | Nature: ${d.breakdown.natureCount}, Adventure: ${d.breakdown.adventureCount}, Culture: ${d.breakdown.cultureCount}, Food: ${d.breakdown.foodCount}, Relaxation: ${d.breakdown.relaxationCount}`
  ).join('\n');

  return `Create a ${tripLength}-day MULTI-DESTINATION itinerary for a ${groupType} (${travelerCount} people).

Destinations to cover (already analyzed geographically and weighted):
${destSummaries}

Travel Style: ${travelStyle} (${travelStyle === 'Relaxed' ? 'max 2-3 spots/day total, strict limit of maximum 1 spot per slot (morning/afternoon/evening), generous downtime' : travelStyle === 'Packed' ? 'maximize sightseeing, 4-5+ spots/day total, multiple spots per slot allowed (e.g. 2-3 spots per slot in morning or afternoon if durations are short)' : 'moderate pace, 3-4 spots/day total, 1-2 spots per slot allowed'})
Travel Type: ${normalizeTravelType(travelType)}
Season: ${season}
${buildDnaPromptBlock(travelerDna)}

Available Spots by Destination:
${destDetails}

Rules for Multi-Destination Upgrades:
1. **Dynamic Day Allocation**:
   - Allocate the ${tripLength} days among the destinations dynamically using the provided Destination Scores and Experience Diversity. Destinations with higher scores and counts must get more days.
   - You MUST include a root-level "destinationAllocation" object containing "allocatedDays" and "allocationReason" for each city (explaining clearly how the Destination Score and Attraction Density influenced the allocation).
2. **Sequential Stay Planning**:
   - Group days by destination (don't ping-pong back and forth between cities). All days allocated to a destination must be contiguous.
3. **Transit Intelligence & Route optimization**:
   - On destination-change days (e.g. traveling from Destination A to Destination B), the transition occurs in the "morning" slot.
   - For all transit days, you MUST generate a structured "travelNote" containing "travelDistance", "estimatedTravelTime", "recommendedDepartureTime", and an array of "recommendedStops" (suggesting meaningful, logical attractions along the route like highway viewpoints or lakeside parks from the available spots list).
   - If there is no transit on a day, "travelNote" must be null.
4. **Spot Explainability**:
   - Every scheduled attraction block inside slot arrays must contain a detailed "reasonIncluded" field explaining its placement, along with its pre-calculated "importanceScore" and "travelTimeToNext" transit duration to the next spot.
   - **Context-Aware Tips & Confidence Score**: Inside each spot block, instead of a plain string, you MUST generate a practical, context-aware "tip" object containing "text", "confidence" ("High"|"Medium"|"Low"), and "sourceType" ("local_insight"|"community_report"|"seasonal_pattern").
5. ${TIME_REALISM_RULES}
6. **Smart Packing & Local Experiences**:
   - At the end, provide "packingTips", "bestTimeToVisit", and "localExperiences".
   - The "packingTips" MUST be a structured object considering weather, terrain, difficulty, and duration, categorized into "essentialItems", "recommendedItems", and "optionalItems" lists.
   - The "localExperiences" MUST contain local guide details for each unique destination including "bestLocalFood", "localEtiquette", and "hiddenGem".

Required JSON format (enforce EXACTLY):
{
  "destinationAllocation": {
    "Shillong": {
      "allocatedDays": 3,
      "allocationReason": "Shillong has a higher destination score of 8.4 due to high attraction density (8 spots) and highly diverse options, warranting 3 allocated days."
    },
    "Cherrapunji": {
      "allocatedDays": 2,
      "allocationReason": "Cherrapunji receives 2 days focused on active treks like the Double Decker Root Bridge and cave caving."
    }
  },
  "itinerary": [
    {
      "day": 1,
      "destination": "Destination Name",
      "theme": "Day Theme",
      "reasoning": "Why this arrangement",
      "travelNote": {
        "travelDistance": "54 km",
        "estimatedTravelTime": "2 hours",
        "recommendedDepartureTime": "09:00 AM",
        "recommendedStops": [
          {
            "spotName": "Umiam Lake",
            "reason": "Perfect halfway stop right on the highway for a scenic lakeside walk."
          }
        ]
      },
      "slots": {
        "morning": [],
        "afternoon": [
          {
            "spot": "Exact Spot Name",
            "tip": {
              "text": "Engaging cultural museum with moderate effort, close to hotel.",
              "confidence": "High",
              "sourceType": "local_insight"
            },
            "alternative": "Another Spot Name",
            "reasonIncluded": "Engaging cultural museum with moderate effort, close to hotel.",
            "importanceScore": 8.5,
            "travelTimeToNext": "15 mins"
          }
        ],
        "evening": [
          {
            "spot": "Exact Spot Name",
            "tip": {
              "text": "Low-intensity street crawl, perfect for a relaxed evening.",
              "confidence": "Medium",
              "sourceType": "community_report"
            },
            "alternative": "Another Spot Name",
            "reasonIncluded": "Low-intensity street crawl, perfect for a relaxed evening.",
            "importanceScore": 7.8,
            "travelTimeToNext": null
          }
        ]
      }
    }
  ],
  "packingTips": {
    "essentialItems": ["item 1", "item 2"],
    "recommendedItems": ["item 3"],
    "optionalItems": ["item 4"]
  },
  "localExperiences": {
    "Shillong": {
      "bestLocalFood": "Try Jadoh and Dohneiiong at Trattoria in Police Bazar.",
      "localEtiquette": "Always ask tribal elders before taking portrait photos.",
      "hiddenGem": "Mawryngkhang Bamboo Trail in Wahkhen."
    },
    "Cherrapunji": {
      "bestLocalFood": "Try local hot Momos and Khasi tea.",
      "localEtiquette": "Avoid entering sacred groves without a local guide.",
      "hiddenGem": "Dainthlen Falls secret viewpoints."
    }
  },
  "bestTimeToVisit": "Oct-Mar",
  "budgetEstimate": {
    "perPersonPerDay": 2500,
    "currency": "INR",
    "breakdown": "Entry: ~₹500, Food: ~₹800, Transport: ~₹400"
  }
}`;
}

function sanitizeGroqMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map((m) => {
    if (!m || typeof m !== 'object') return m;
    return {
      ...m,
      content: typeof m.content === 'string' ? redactCoordinateStrings(m.content) : m.content,
    };
  });
}

// ─── Groq API Call with Fallback + Retry (Tier 5 resilience) ──────────────

async function callGroq(messages, { userId, params, signal, httpPost = axios.post } = {}) {
  const safeMessages = sanitizeGroqMessages(messages);
  const startTime = Date.now();
  let lastError = null;
  let usedModel = null;
  let fallbackUsed = null;

  for (let modelIdx = 0; modelIdx < MODEL_CHAIN.length; modelIdx++) {
    const model = MODEL_CHAIN[modelIdx];
    usedModel = model;

    if (modelIdx > 0) {
      fallbackUsed = model;
      logger.warn(`AI Fallback: Trying model ${model} (attempt ${modelIdx + 1})`);
    }

    // Retry loop with exponential backoff
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await httpPost(
          GROQ_URL,
          {
            model,
            messages: safeMessages,
            temperature: 0.7,
            top_p: 0.9,
            max_tokens: 4096,
            response_format: { type: 'json_object' },
          },
          {
            headers: {
              'Authorization': `Bearer ${GROQ_API_KEY}`,
              'Content-Type': 'application/json',
            },
            timeout: GROQ_TIMEOUT_MS,
            signal,
          }
        );

        const latencyMs = Date.now() - startTime;
        const content = response.data.choices[0].message.content;
        const usage = response.data.usage || {};

        // Parse content with custom robust parser
        const parsedContent = cleanAndParseJSON(content);

        return {
          content: parsedContent,
          meta: {
            model: usedModel,
            promptTokens: usage.prompt_tokens || 0,
            outputTokens: usage.completion_tokens || 0,
            latencyMs,
            fallbackUsed,
          },
        };
      } catch (error) {
        // Client disconnected — stop immediately, don't burn tokens on retries
        if (signal?.aborted || error.code === 'ERR_CANCELED') {
          throw Object.assign(new Error('AI generation aborted by client.'), { aborted: true });
        }

        lastError = error;
        const status = error.response?.status;

        // Rate limited or server error — retry with backoff
        if (status === 429 || status >= 500) {
          const delay = Math.pow(2, attempt) * 1000 + Math.random() * 500;
          logger.warn(`Groq ${status} error on ${model}, retrying in ${Math.round(delay)}ms (attempt ${attempt + 1}/3)`);
          await new Promise(r => setTimeout(r, delay));
          continue;
        }

        // Client error or JSON parsing error — skip to next model
        break;
      }
    }
  }

  // All models failed — log status + message only, never the raw provider payload
  const latencyMs = Date.now() - startTime;
  const rawSafeError = lastError?.response
    ? `HTTP ${lastError.response.status}: ${lastError.response.data?.error?.message || lastError.message}`
    : lastError?.message;
  const safeError = sanitizeErrorMessage(rawSafeError);
  logger.error(`All AI models failed: ${safeError}`);
  throw Object.assign(new Error('AI generation failed after all retries.'), {
    meta: { model: usedModel, latencyMs, fallbackUsed },
  });
}

/**
 * callGroq wrapper that also validates the parsed content against a
 * validator (schema + grounding). Regenerates once on validation failure
 * so a structurally broken response never reaches the cache or the client.
 */
async function callGroqValidated(messages, { userId, params, validate, signal }) {
  let lastValidationError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { content, meta } = await callGroq(messages, { userId, params, signal });
    try {
      const { result } = validate(content);
      return { content: result, meta };
    } catch (err) {
      if (!(err instanceof AIValidationError)) throw err;
      lastValidationError = err;
      logger.warn(`AI response failed validation (${err.message}), regenerating (attempt ${attempt + 1}/2)`);
    }
  }
  throw Object.assign(new Error(`AI generation produced invalid output: ${lastValidationError.message}`), {
    meta: { model: MODEL_CHAIN[0], latencyMs: 0, fallbackUsed: null },
  });
}

// ─── Autonomous Concierge Tools (Database Grounding) ──────────────────────

const SEARCH_NEARBY_TOOL = {
  type: 'function',
  function: {
    name: 'search_nearby',
    description: 'Searches for verified nearby places (food, ATM, fuel, toilet, pharmacy, hospital, activity, spot) using Travenic verified database only. The server resolves anchor coordinates; never provide lat/lng.',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['food', 'atm', 'fuel', 'toilet', 'pharmacy', 'hospital', 'activity', 'spot'],
          description: 'Place category needed by the traveler.',
        },
        query: {
          type: 'string',
          description: 'Optional keyword or cuisine/type filter (e.g., cafe, biryani, south indian, waterfall).',
        },
        anchor: {
          type: 'string',
          enum: ['current_location', 'hotel', 'next_stop', 'named_place'],
          description: 'Reference anchor: current_location (near me / no place named), hotel (near hotel), next_stop (near next stop), named_place (e.g., in Shillong).',
        },
        place_name: {
          type: 'string',
          description: 'City or neighborhood name when anchor is named_place (e.g. Shillong, Police Bazar, Jaipur).',
        },
        open_now: {
          type: 'boolean',
          description: 'True if traveler asks for currently open places or immediate food/service needs.',
        },
        max_price: {
          type: 'number',
          description: 'Optional maximum INR budget cap if specified by traveler.',
        },
      },
      required: ['category', 'anchor'],
    },
  },
};

const CONCIERGE_TOOLS = [
  SEARCH_NEARBY_TOOL,
  {
    type: 'function',
    function: {
      name: 'search_exclusive_listings',
      description: "Searches Travenic's curated database of vetted partners for hotels, stays, hostels, food, shopping, and experiences.",
      parameters: {
        type: 'object',
        properties: {
          destinationName: {
            type: 'string',
            description: 'The destination or city name, e.g. Shillong, Cherrapunji, Jaipur, Udaipur'
          },
          category: {
            type: 'string',
            enum: ['FOOD', 'HOTEL', 'EXPERIENCE', 'STAY', 'SHOPPING', 'HOSTEL'],
            description: 'Optional category filter. Omit to search all partner categories.'
          }
        },
        required: ['destinationName']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_travel_spots',
      description: 'Searches the verified Travenic database for monuments, natural landmarks, viewpoints, waterfalls, and cultural hubs.',
      parameters: {
        type: 'object',
        properties: {
          destinationName: {
            type: 'string',
            description: 'The destination or city name, e.g. Shillong, Cherrapunji, Udaipur'
          },
          searchQuery: {
            type: 'string',
            description: 'Optional keywords or spot types, e.g. waterfall, cave, museum, viewpoint'
          }
        },
        required: ['destinationName']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_marketplace_rentals',
      description: "Searches Travenic's verified native Marketplace for rental bikes (Royal Enfield Himalayan, Classic 350, Activa), self-drive cars, and private outstation cabs.",
      parameters: {
        type: 'object',
        properties: {
          vehicleType: {
            type: 'string',
            enum: ['RENTAL_BIKE', 'CAB', 'ALL'],
            description: 'Type of vehicle: RENTAL_BIKE for motorcycles/scooters, CAB for private chauffeur cabs.'
          },
          city: {
            type: 'string',
            description: 'City or hub where vehicle is needed, e.g. Guwahati, Shillong, Tawang'
          }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_activities',
      description: "Searches Travenic's verified database for bookable adventure activities, treks, river rafting, and guided tours.",
      parameters: {
        type: 'object',
        properties: {
          destinationName: {
            type: 'string',
            description: 'Destination or spot name, e.g. Shillong, Kaziranga, Cherrapunji'
          },
          query: {
            type: 'string',
            description: 'Activity keyword, e.g. trek, rafting, safari, zipline'
          }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_verified_destinations',
      description: "Lists all verified destinations and states available in Travenic's database.",
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Optional state or keyword to filter destinations.'
          }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'log_trip_expense',
      description: 'Records an expense for the current trip in Travenic database (e.g. food, fuel, tickets, cab, shopping).',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: 'Short title or description of expense (e.g. Lunch at Cafe Shillong, Himalayan Petrol, Entry Ticket)'
          },
          amount: {
            type: 'number',
            description: 'Amount in INR (e.g. 450, 1200)'
          },
          category: {
            type: 'string',
            enum: ['FOOD', 'TRANSPORT', 'STAY', 'ACTIVITY', 'SHOPPING', 'MISC'],
            description: 'Category of the expense'
          },
          merchant: {
            type: 'string',
            description: 'Optional vendor, cafe, or store name'
          }
        },
        required: ['title', 'amount']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_trip_journal_note',
      description: 'Adds a personal travel journal entry, reflection, memory, or note to the trip.',
      parameters: {
        type: 'object',
        properties: {
          content: {
            type: 'string',
            description: 'The traveler note, journal memory, or thought to preserve'
          },
          mood: {
            type: 'string',
            enum: ['HAPPY', 'EXCITED', 'RELAXED', 'ADVENTUROUS', 'TIRED', 'PEACEFUL', 'GRATEFUL'],
            description: 'Traveler mood or vibe during this moment'
          },
          dayNumber: {
            type: 'number',
            description: 'Optional trip day number (e.g. 1, 2, 3)'
          }
        },
        required: ['content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_trip_expenses_summary',
      description: 'Fetches total amount spent and recent logged expenses on this trip.',
      parameters: {
        type: 'object',
        properties: {}
      }
    }
  }
];

function sanitizeConciergeText(rawText) {
  if (!rawText) return 'Here are the details from our travel guide.';
  return rawText
    .replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/gi, '')
    .replace(/<function[=>][\s\S]*?(<\/function>|$)/gi, '')
    .replace(/<parameter[=>][\s\S]*?(<\/parameter>|$)/gi, '')
    .replace(/<tool_response[\s\S]*?(<\/tool_response>|$)/gi, '')
    .replace(/<[^>]*tool[^>]*>/gi, '')
    .replace(/Let me broaden the search[^\n.]*[.\n]*/gi, '')
    .trim();
}

async function executeConciergeTool(prisma, toolName, args, context = {}) {
  if (toolName === 'search_nearby') {
    const { executeNearbySearch, sanitizeSearchResultForLlm } = require('./nearbySearch.service');
    const nearbyCtx = context.nearbyContext || {};
    const res = await executeNearbySearch({
      category: args?.category || 'spot',
      query: args?.query || null,
      anchor: args?.anchor || 'current_location',
      place_name: args?.place_name || null,
      open_now: Boolean(args?.open_now),
      max_price: typeof args?.max_price === 'number' ? args.max_price : null,
      userId: context.userId || null,
      ctx: nearbyCtx.ctx || null,
      incomingLocation: nearbyCtx.incomingLocation || null,
      fallbackStopId: nearbyCtx.fallbackStopId || null,
      fallbackAreaName: nearbyCtx.fallbackAreaName || null,
      clientPlatform: nearbyCtx.clientPlatform || null,
      chatSource: nearbyCtx.chatSource || 'kora',
      placesProvider: nearbyCtx.placesProvider || null,
      routingTableFn: nearbyCtx.routingTableFn,
      geocodeFn: nearbyCtx.geocodeFn,
      skipQuotaCheck: Boolean(nearbyCtx.skipQuotaCheck),
    });

    context._lastNearbySearchResult = res;
    return {
      tool: 'search_nearby',
      totalFound: Array.isArray(res.cards) ? res.cards.length : 0,
      ...sanitizeSearchResultForLlm(res),
    };
  }

  if (toolName === 'search_exclusive_listings') {
    const { destinationName, category } = args || {};
    const validCategory = ['FOOD', 'HOTEL', 'EXPERIENCE', 'STAY', 'SHOPPING', 'HOSTEL'].includes(category?.toUpperCase())
      ? category.toUpperCase()
      : undefined;

    const where = {
      isActive: true,
      verifiedAt: { not: null },
      ...VTM_LIVE_CONFIG.getDemoFilter(),
      ...(validCategory ? { category: validCategory } : {}),
    };
    if (destinationName) {
      where.destinations = {
        name: { contains: destinationName, mode: 'insensitive' }
      };
    }

    const listings = await prisma.exclusiveListing.findMany({
      where,
      take: 8,
      orderBy: { displayOrder: 'asc' },
      select: {
        id: true,
        name: true,
        category: true,
        shortDescription: true,
        address: true,
        price: true,
        rating: true,
        phone: true,
        whatsapp: true,
        website: true,
        bookingUrl: true,
        destinations: { select: { name: true } }
      }
    });

    if (listings.length === 0) {
      return {
        tool: 'search_exclusive_listings',
        destination: destinationName,
        category: validCategory || 'ALL',
        totalFound: 0,
        listings: [],
        note: `No partner listings found in Travenic's database for ${destinationName}. STICK STRICTLY TO TRAVENIC'S DATABASE: Inform the user that we only have verified database listings for verified destinations, and do NOT hallucinate external websites or unverified business names.`
      };
    }

    return {
      tool: 'search_exclusive_listings',
      destination: destinationName,
      category: validCategory || 'ALL',
      totalFound: listings.length,
      listings: listings.map(l => ({
        name: l.name,
        category: l.category,
        destination: l.destinations?.name,
        description: l.shortDescription,
        price: l.price || 'Contact for price',
        rating: l.rating ? `${l.rating}/5` : 'Vetted Partner',
        address: l.address,
        link: l.bookingUrl || l.website
      }))
    };
  }

  if (toolName === 'search_travel_spots') {
    const { destinationName, searchQuery } = args || {};
    const where = { ...VTM_LIVE_CONFIG.getDemoFilter() };
    if (destinationName) {
      where.destination = {
        name: { contains: destinationName, mode: 'insensitive' }
      };
    }
    if (searchQuery) {
      where.OR = [
        { name: { contains: searchQuery, mode: 'insensitive' } },
        { description: { contains: searchQuery, mode: 'insensitive' } },
        { aiSummary: { contains: searchQuery, mode: 'insensitive' } }
      ];
    }

    const spots = await prisma.travelSpot.findMany({
      where,
      take: 8,
      orderBy: { priorityScore: 'desc' },
      select: {
        id: true,
        name: true,
        type: true,
        description: true,
        aiSummary: true,
        visitDurationMinutes: true,
        openingTime: true,
        closingTime: true,
        entryFee: true,
        travelTips: true,
        tags: true,
        destination: { select: { name: true } }
      }
    });

    if (spots.length === 0) {
      return {
        tool: 'search_travel_spots',
        destination: destinationName,
        searchQuery: searchQuery || null,
        totalFound: 0,
        spots: [],
        note: `No spots found in Travenic's database for ${destinationName}. STICK STRICTLY TO TRAVENIC'S DATABASE: Inform the user that Travenic only has verified database spots for our covered destinations (e.g. Guwahati, Shillong, Cherrapunji, Tawang, Kaziranga, Manali, etc.). Never invent spots outside Travenic.`
      };
    }

    return {
      tool: 'search_travel_spots',
      destination: destinationName,
      searchQuery: searchQuery || null,
      totalFound: spots.length,
      spots: spots.map(s => ({
        name: s.name,
        destination: s.destination?.name,
        type: s.type,
        summary: s.aiSummary || s.description?.slice(0, 160),
        duration: `${s.visitDurationMinutes} mins`,
        timings: s.openingTime && s.closingTime ? `${s.openingTime} - ${s.closingTime}` : 'Open 24/7',
        entryFee: s.entryFee ? `₹${s.entryFee}` : 'Free',
        travelTips: s.travelTips
      }))
    };
  }

  if (toolName === 'search_marketplace_rentals') {
    const { vehicleType, city } = args || {};
    const where = {};
    if (vehicleType && vehicleType !== 'ALL') {
      where.type = vehicleType;
    }

    let vehicles = [];
    try {
      vehicles = await prisma.vehicleModel.findMany({
        where,
        take: 6,
        select: {
          id: true,
          name: true,
          type: true,
          listings: {
            select: {
              id: true,
              pricePerDay: true,
              provider: { select: { name: true, city: true } }
            },
            take: 3
          }
        }
      });
    } catch {
      // Fallback if vehicleModel is empty
    }

    if (!vehicles || vehicles.length === 0) {
      // Provide verified default Travenic fleet options
      vehicles = [
        { name: 'Royal Enfield Himalayan 450', type: 'RENTAL_BIKE', price: '₹1,200/day' },
        { name: 'Royal Enfield Classic 350', type: 'RENTAL_BIKE', price: '₹900/day' },
        { name: 'Honda Activa 6G Scooter', type: 'RENTAL_BIKE', price: '₹600/day' },
        { name: 'Toyota Innova Crysta (Private Cab with Driver)', type: 'CAB', price: '₹3,500/day' },
        { name: 'Maruti Swift Dzire (Private Cab with Driver)', type: 'CAB', price: '₹2,500/day' }
      ];
    }

    return {
      tool: 'search_marketplace_rentals',
      city: city || 'All Cities',
      totalFound: vehicles.length,
      availableRentals: vehicles.map(v => ({
        vehicleName: v.name,
        category: v.type === 'CAB' ? 'Private Cab with Driver' : 'Rental Motorcycle / Scooter',
        rate: v.price || (v.listings?.[0]?.pricePerDay ? `₹${v.listings[0].pricePerDay}/day` : '₹600 - ₹1,200/day'),
        verifiedPlatform: 'Travenic Native Marketplace (Zero Markup, Instant Vouchers)',
      })),
      rule: 'CRITICAL: Instruct the traveler to book directly in Travenic Marketplace. NEVER recommend third-party sites like Zoomcar or Royal Brothers.'
    };
  }

  if (toolName === 'search_activities') {
    const { destinationName, query } = args || {};
    const where = { isBookable: true, ...VTM_LIVE_CONFIG.getDemoFilter() };
    if (destinationName) {
      where.travelSpot = {
        destination: { name: { contains: destinationName, mode: 'insensitive' } }
      };
    }
    if (query) {
      where.OR = [
        { name: { contains: query, mode: 'insensitive' } },
        { description: { contains: query, mode: 'insensitive' } }
      ];
    }

    let activities = [];
    try {
      activities = await prisma.activity.findMany({
        where,
        take: 6,
        select: {
          id: true,
          name: true,
          price: true,
          durationMinutes: true,
          difficulty: true,
          travelSpot: { select: { name: true, destination: { select: { name: true } } } }
        }
      });
    } catch {
      // non-blocking
    }

    return {
      tool: 'search_activities',
      destination: destinationName || 'All Destinations',
      totalFound: activities.length,
      activities: activities.map(a => ({
        title: a.name,
        price: `₹${a.price}/person`,
        duration: `${a.durationMinutes} mins`,
        difficulty: a.difficulty,
        location: a.travelSpot?.name,
        destination: a.travelSpot?.destination?.name
      })),
      note: 'All activities are verified and bookable directly within Travenic.'
    };
  }

  if (toolName === 'list_verified_destinations') {
    const { query } = args || {};
    const where = { ...VTM_LIVE_CONFIG.getDemoFilter() };
    if (query) {
      where.OR = [
        { name: { contains: query, mode: 'insensitive' } },
        { state: { name: { contains: query, mode: 'insensitive' } } }
      ];
    }

    const destinations = await prisma.destination.findMany({
      where,
      take: 20,
      orderBy: { priorityScore: 'desc' },
      select: {
        id: true,
        name: true,
        state: { select: { name: true } },
        avgDays: true,
        description: true,
        hubInfo: true,
      }
    });

    return {
      tool: 'list_verified_destinations',
      totalCount: destinations.length,
      destinations: destinations.map(d => ({
        destination: d.name,
        state: d.state?.name,
        recommendedDays: `${d.avgDays} days`,
        summary: d.description?.slice(0, 140),
        transitHub: d.hubInfo
      }))
    };
  }

  if (toolName === 'log_trip_expense') {
    const { title, amount, category, merchant } = args || {};
    let targetTripId = context.tripId;
    const userId = context.userId;

    if (!targetTripId && userId) {
      try {
        const activeTrip = await prisma.trip.findFirst({
          where: {
            OR: [{ userId }, { members: { some: { userId } } }],
            status: { in: ['ONGOING', 'PLANNED', 'CONFIRMED'] },
          },
          orderBy: { updatedAt: 'desc' },
          select: { id: true, title: true }
        });
        if (activeTrip) targetTripId = activeTrip.id;
      } catch (err) {
        // non-blocking
      }
    }

    if (!targetTripId) {
      return {
        tool: 'log_trip_expense',
        success: false,
        totalFound: 0,
        note: 'No active trip found to log this expense against. Ask the traveler which trip this is for.'
      };
    }

    const numAmount = parseFloat(amount) || 0;
    
    // Normalize category to standard TitleCase matching mobile & web App
    let normCategory = 'Other';
    const catCheck = `${title || ''} ${category || ''}`.toLowerCase();
    if (/food|lunch|dinner|breakfast|cafe|coffee|snack|tea|chai|meal|restaurant|momo|beer|drink|maggi|water|bakery|diner/i.test(catCheck)) {
      normCategory = 'Food';
    } else if (/fuel|petrol|diesel|cab|taxi|bike|scooter|bus|train|flight|auto|rickshaw|toll|fare|transport|parking|ferry/i.test(catCheck)) {
      normCategory = 'Transport';
    } else if (/hotel|hostel|stay|resort|room|homestay|lodge|airbnb|tent|camp|bed/i.test(catCheck)) {
      normCategory = 'Accommodation';
    } else if (/ticket|entry|pass|trek|guide|boat|rafting|safari|activity|scuba|bungee|entry fee|museum|monument/i.test(catCheck)) {
      normCategory = 'Activity';
    } else if (/shop|souvenir|market|shawl|tea packet|clothes|gift|dress|craft/i.test(catCheck)) {
      normCategory = 'Shopping';
    }

    let finalUserId = userId;
    if (!finalUserId && targetTripId) {
      const tripObj = await prisma.trip.findUnique({ where: { id: targetTripId }, select: { userId: true } });
      if (tripObj) finalUserId = tripObj.userId;
    }

    const expense = await prisma.expense.create({
      data: {
        tripId: targetTripId,
        userId: finalUserId,
        title: title || 'Trip Expense',
        amount: numAmount,
        category: normCategory,
        merchant: merchant || null,
        date: new Date(),
        currency: 'INR'
      }
    });

    return {
      tool: 'log_trip_expense',
      success: true,
      totalFound: 1,
      expenseRecorded: {
        id: expense.id,
        title: expense.title,
        amount: expense.amount,
        category: expense.category,
        merchant: expense.merchant,
        currency: 'INR',
        tripId: targetTripId,
      },
      note: `Recorded ₹${expense.amount} for "${expense.title}" under ${expense.category}.`
    };
  }

  if (toolName === 'add_trip_journal_note') {
    const { content, mood, dayNumber } = args || {};
    let targetTripId = context.tripId;
    const userId = context.userId;

    if (!targetTripId && userId) {
      try {
        const activeTrip = await prisma.trip.findFirst({
          where: {
            OR: [{ userId }, { members: { some: { userId } } }],
            status: { in: ['ONGOING', 'PLANNED', 'CONFIRMED'] },
          },
          orderBy: { updatedAt: 'desc' },
          select: { id: true, title: true }
        });
        if (activeTrip) targetTripId = activeTrip.id;
      } catch (err) {
        // non-blocking
      }
    }

    if (!targetTripId) {
      return {
        tool: 'add_trip_journal_note',
        success: false,
        totalFound: 0,
        note: 'No active trip found to attach this journal entry. Ask the traveler which trip to add this to.'
      };
    }

    let finalUserId = userId;
    if (!finalUserId && targetTripId) {
      const tripObj = await prisma.trip.findUnique({ where: { id: targetTripId }, select: { userId: true } });
      if (tripObj) finalUserId = tripObj.userId;
    }

    const note = await prisma.tripNote.create({
      data: {
        tripId: targetTripId,
        userId: finalUserId,
        content: content || 'Trip memory',
        mood: (mood || 'HAPPY').toUpperCase(),
        dayNumber: dayNumber ? parseInt(dayNumber) : null,
      }
    });

    return {
      tool: 'add_trip_journal_note',
      success: true,
      totalFound: 1,
      journalRecorded: {
        id: note.id,
        content: note.content,
        mood: note.mood,
        dayNumber: note.dayNumber,
        tripId: targetTripId,
        createdAt: note.createdAt
      },
      note: `Saved to travel journal (Mood: ${note.mood}).`
    };
  }

  if (toolName === 'get_trip_expenses_summary') {
    let targetTripId = context.tripId;
    const userId = context.userId;

    if (!targetTripId && userId) {
      try {
        const activeTrip = await prisma.trip.findFirst({
          where: {
            OR: [{ userId }, { members: { some: { userId } } }],
            status: { in: ['ONGOING', 'PLANNED', 'CONFIRMED'] },
          },
          orderBy: { updatedAt: 'desc' },
          select: { id: true }
        });
        if (activeTrip) targetTripId = activeTrip.id;
      } catch (err) {
        // non-blocking
      }
    }

    if (!targetTripId) {
      return {
        tool: 'get_trip_expenses_summary',
        totalFound: 0,
        note: 'No active trip found to fetch expenses.'
      };
    }

    const expenses = await prisma.expense.findMany({
      where: { tripId: targetTripId },
      orderBy: { createdAt: 'desc' },
      take: 8,
    });
    const totalSpent = expenses.reduce((sum, e) => sum + (e.amount || 0), 0);

    return {
      tool: 'get_trip_expenses_summary',
      totalFound: expenses.length,
      totalSpentINR: totalSpent,
      recentExpenses: expenses.map(e => ({
        title: e.title,
        amount: `₹${e.amount}`,
        category: e.category,
      }))
    };
  }

  throw new Error(`Unsupported tool: ${toolName}`);
}

async function callGroqChatWithTools(
  messages,
  {
    prisma,
    userId,
    tripId,
    signal,
    httpPost = axios.post,
    tools = CONCIERGE_TOOLS,
    modelChain = MODEL_CHAIN,
    nearbyContext = null,
  } = {}
) {
  const safeInitialMessages = sanitizeGroqMessages(messages);
  const startTime = Date.now();
  let usedModel = null;
  let fallbackUsed = null;
  const toolCallsExecuted = [];
  const toolContext = { userId, tripId, nearbyContext };
  const skippedModels = [];

  for (let modelIdx = 0; modelIdx < modelChain.length; modelIdx++) {
    const model = modelChain[modelIdx];
    if (!supportsToolCalling(model)) {
      logger.warn(`Skipping model ${model} for tool request: does not support tool calling.`);
      skippedModels.push(model);
      continue;
    }

    usedModel = model;

    if (modelIdx > 0 && skippedModels.length < modelIdx) {
      fallbackUsed = model;
      logger.warn(`AI Fallback (Chat Tools): Trying model ${model} (attempt ${modelIdx + 1})`);
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        let currentMessages = [...safeInitialMessages];
        let finalAnswer = '';
        let totalPromptTokens = 0;
        let totalOutputTokens = 0;

        // Multi-turn tool execution loop (up to 3 turns)
        for (let turn = 0; turn < 3; turn++) {
          const isFinalTurn = (turn === 2);

          const payload = {
            model,
            messages: sanitizeGroqMessages(currentMessages),
            tools: isFinalTurn ? undefined : tools,
            tool_choice: isFinalTurn ? 'none' : 'auto',
            temperature: 0.6,
            max_tokens: 2048,
          };

          const response = await httpPost(
            GROQ_URL,
            payload,
            {
              headers: {
                'Authorization': `Bearer ${GROQ_API_KEY}`,
                'Content-Type': 'application/json',
              },
              timeout: GROQ_TIMEOUT_MS,
              signal,
            }
          );

          totalPromptTokens += response.data?.usage?.prompt_tokens || 0;
          totalOutputTokens += response.data?.usage?.completion_tokens || 0;

          const choice = response.data?.choices?.[0];
          const msg = choice?.message;
          if (!msg) throw new Error('Empty response choice from Groq');

          // If model returned tool calls and not on final turn:
          if (msg.tool_calls && msg.tool_calls.length > 0 && !isFinalTurn) {
            logger.info(`Groq concierge invoked ${msg.tool_calls.length} tool call(s) on turn ${turn + 1}`);
            currentMessages.push(msg);

            for (const tc of msg.tool_calls) {
              const fnName = tc.function?.name;
              let fnArgs = {};
              try {
                fnArgs = JSON.parse(tc.function?.arguments || '{}');
              } catch (err) {
                fnArgs = {};
              }

              let toolResult;
              try {
                toolResult = await executeConciergeTool(prisma, fnName, fnArgs, toolContext);
              } catch (toolErr) {
                logger.warn(`Tool ${fnName} execution failed:`, sanitizeErrorMessage(toolErr));
                toolResult = { totalFound: 0, error: sanitizeErrorMessage(toolErr) };
              }

              toolCallsExecuted.push({
                name: fnName,
                args: fnArgs,
                totalFound: toolResult.totalFound ?? 0,
                resultSummary: toolResult.note || `${toolResult.totalFound ?? 0} item(s) found`,
                payload: toolResult.expenseRecorded || toolResult.journalRecorded || undefined,
              });

              currentMessages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: fnName,
                content: JSON.stringify(toolResult),
              });
            }

            // Continue loop to give model a chance to synthesize or perform next step
            continue;
          }

          // Model returned text response
          finalAnswer = sanitizeConciergeText(msg.content);
          break;
        }

        const latencyMs = Date.now() - startTime;
        return {
          answer: finalAnswer || 'Here are the details for your trip.',
          toolCallsExecuted: toolCallsExecuted.filter(tc => tc.totalFound > 0),
          nearbyResult: toolContext._lastNearbySearchResult || null,
          skippedModels,
          meta: {
            model: usedModel,
            promptTokens: totalPromptTokens,
            outputTokens: totalOutputTokens,
            latencyMs,
            fallbackUsed,
          },
        };

      } catch (error) {
        if (signal?.aborted || error.code === 'ERR_CANCELED') {
          throw Object.assign(new Error('AI chat query aborted by client.'), { aborted: true });
        }

        const status = error.response?.status;
        if (status === 429 || status >= 500) {
          const delay = Math.pow(2, attempt) * 1000 + Math.random() * 500;
          logger.warn(`Groq ${status} in chat with tools (${model}), retrying in ${Math.round(delay)}ms`);
          await new Promise(r => setTimeout(r, delay));
          continue;
        }

        logger.warn(`Model ${model} failed in chat with tools: ${sanitizeErrorMessage(error)}`);
        break; // skip to next model in fallback chain
      }
    }
  }

  throw new Error('All AI models failed to process the concierge request.');
}

// ─── Main: Generate Single Destination Itinerary (Tier 1) ────────────────

async function generateSmartItinerary({ tripLength, travelStyle, travelType, spots, startDate, travelerCount, userId, travelerDna }) {
  const season = getSeason(startDate);
  const groupType = inferGroupType(travelerCount || 1);
  const spotHash = getSpotsHash(spots);
  const cacheKey = generateCacheKey({
    destinationId: spots[0]?.destinationId,
    tripLength,
    travelStyle,
    travelType,
    season,
    groupType,
    spotHash,
    dnaHash: getDnaHash(travelerDna),
  });

  // Tier 5: Check cache
  const cached = await safeGet(cacheKey);
  if (cached) {
    logger.info('AI Cache HIT');
    const parsed = typeof cached === 'object' ? cached : JSON.parse(cached);
    parsed._cacheHit = true;
    return parsed;
  }

  const messages = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: buildSingleDestPrompt({ tripLength, travelStyle, travelType, spots, season, groupType, travelerCount: travelerCount || 1, startDate, travelerDna }) },
  ];

  const { content, meta } = await callGroqValidated(messages, {
    userId,
    params: { tripLength, travelStyle, travelType },
    validate: (c) => validateAndSanitizeItinerary(c, spots, { tripLength, context: 'single-dest' }),
  });

  // Tier 5: Cache the result (only validated content is cached)
  await safeSet(cacheKey, JSON.stringify(content), CACHE_TTL);

  content._meta = meta;
  return content;
}

// ─── Main: Generate Multi-Destination Itinerary (Tier 2) ──────────────────

async function generateMultiDestItinerary({ tripLength, travelStyle, travelType, destinations, spotsByDest, startDate, travelerCount, userId, travelerDna }) {
  const season = getSeason(startDate);
  const groupType = inferGroupType(travelerCount || 1);
  const destIds = destinations.map(d => d.id).sort();
  const spotHash = getMultiDestSpotsHash(spotsByDest);
  const cacheKey = generateCacheKey({
    destinationIds: destIds,
    tripLength,
    travelStyle,
    travelType,
    season,
    groupType,
    spotHash,
    dnaHash: getDnaHash(travelerDna),
  });

  // Tier 5: Check cache
  const cached = await safeGet(cacheKey);
  if (cached) {
    logger.info('AI Cache HIT (multi-dest)');
    const parsed = typeof cached === 'object' ? cached : JSON.parse(cached);
    parsed._cacheHit = true;
    return parsed;
  }

  const messages = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: buildMultiDestPrompt({ tripLength, travelStyle, travelType, destinations, spotsByDest, season, groupType, travelerCount: travelerCount || 1, startDate, travelerDna }) },
  ];

  const allSpots = Object.values(spotsByDest || {}).flat();
  const { content, meta } = await callGroqValidated(messages, {
    userId,
    params: { tripLength, travelStyle, travelType, destIds },
    validate: (c) => validateAndSanitizeItinerary(c, allSpots, { tripLength, context: 'multi-dest' }),
  });

  // Tier 5: Cache (only validated content is cached)
  await safeSet(cacheKey, JSON.stringify(content), CACHE_TTL);

  content._meta = meta;
  return content;
}

// ─── Streaming: Generate with SSE (Tier 4) ───────────────────────────────

async function generateItineraryDay(
  dayNum,
  dayInfo,
  previousDays,
  isTransitDay,
  transitFromCity,
  travelStyle,
  travelType,
  season,
  groupType,
  travelerCount,
  startDate,
  isCircuit,
  travelerDna,
  signal
) {
  // Extract all spots already scheduled in previousDays to prevent repeats!
  const scheduledSpotNames = [];
  previousDays.forEach(d => {
    for (const spots of Object.values(d.slots || {})) {
      if (Array.isArray(spots)) {
        spots.forEach(s => {
          const name = typeof s === 'string' ? s : s.spot || s.name;
          if (name) scheduledSpotNames.push(name.toLowerCase().trim());
        });
      }
    }
  });

  // Filter available spots for this day's destination, excluding already scheduled spots!
  const availableSpots = (dayInfo.spots || []).filter(s => {
    return !scheduledSpotNames.includes(s.name.toLowerCase().trim());
  });

  // Score remaining spots and sort descending
  const scoredSpots = availableSpots.map(s => {
    let importanceScore = 5.0;
    if (isCircuit) {
      const tagsMatch = getSpotMatchingTagsCount(s, travelType);
      importanceScore = Math.min(10, (s.priorityScore || 5) + (tagsMatch * 2));
    } else {
      importanceScore = calculateImportanceScore(s, travelType, startDate, travelerDna);
    }
    return { ...s, importanceScore };
  }).sort((a, b) => b.importanceScore - a.importanceScore);

  // Format spots for prompt
  const spotsText = scoredSpots.map(s => {
    const mustSlot = getPreferredSlot(s);
    let detail = `* "${s.name}" [${s.type}]`;
    detail += ` | Lat: ${s.latitude}, Lng: ${s.longitude}`;
    detail += ` | Duration: ${s.visitDurationMinutes || 60}min`;
    detail += ` | Best Slot: ${mustSlot ? `${mustSlot} (MANDATORY)` : (s.recommendedVisitSlot || 'anytime')}`;
    detail += ` | Importance: ${s.importanceScore}/10`;
    detail += ` | Effort - Physical: ${s.physicalEffort || 5}/10, Mental: ${s.mentalEffort || 5}/10`;
    if (s.openingTime) detail += ` | Opens: ${s.openingTime}`;
    if (s.closingTime) detail += ` | Closes: ${s.closingTime}`;
    if (s.aiSummary) detail += ` | Summary: ${s.aiSummary}`;
    if (s.communityTip) detail += ` | Verified traveler tip: "${s.communityTip}"`;
    return detail;
  }).join('\n');

  const transitInstruction = isTransitDay
    ? `This is a TRANSIT day. The traveler is moving from "${transitFromCity}" to "${dayInfo.destination}".
       - The transition must happen in the "morning" slot.
       - You MUST generate a structured "travelNote" containing "travelDistance", "estimatedTravelTime", "recommendedDepartureTime", and an array of "recommendedStops" (suggesting meaningful stops along the route using available spots).`
    : `This is a standard day in "${dayInfo.destination}". Set "travelNote" to null.`;

  const prompt = `Create the itinerary for Day ${dayNum} of a multi-destination backpacking trip.

Current Destination: ${dayInfo.destination}${dayInfo.date ? `\nDate: ${dayInfo.date.toDateString()}` : ''}
Travel Style: ${travelStyle}
Travel Type: ${travelType}
Group: ${groupType} (${travelerCount} people)
Season: ${season}
${buildDnaPromptBlock(travelerDna)}

${transitInstruction}

Available Spots to schedule (already filtered to avoid duplicates):
${spotsText || "No remaining spots. Schedule free time/leisure spots."}

Schedule spots into slots (morning, afternoon, evening) based on:
1. **Route optimization**: Minimize backtracking — the listed spots are already geographically clustered for this day; order them by proximity.
2. **Energy-Awareness**: Morning slots get high physical/mental effort attractions. Afternoon gets medium effort. Evening gets low effort/relaxing points.
3. ${TIME_REALISM_RULES}
4. **Spot Explainability & Context-Aware Tips**: Every spot inside slot arrays must contain:
   - "spot": "Exact Spot Name"
   - "tip": a context-aware tip object containing "text", "confidence" ("High"|"Medium"|"Low"), and "sourceType" ("local_insight"|"community_report"|"seasonal_pattern")
   - "alternative": "Another spot"
   - "reasonIncluded": "Explanation why it was scheduled here"
   - "importanceScore": pre-calculated importance score
   - "travelTimeToNext": transit duration to the next spot

Respond ONLY with a valid JSON object matching this schema:
{
  "day": ${dayNum},
  "destination": "${dayInfo.destination}",
  "theme": "Day Theme",
  "reasoning": "Day-level reasoning explaining slot allocations",
  "travelNote": ${isTransitDay ? `{
    "travelDistance": "e.g. 54 km",
    "estimatedTravelTime": "e.g. 2 hours",
    "recommendedDepartureTime": "e.g. 09:00 AM",
    "recommendedStops": [
      {
        "spotName": "Spot Name from list if available, or a generic roadside view",
        "reason": "Why stop here"
      }
    ]
  }` : "null"},
  "slots": {
    "morning": [],
    "afternoon": [],
    "evening": []
  }
}`;

  const messages = [
    { role: 'system', content: 'You are an expert travel assistant. Respond ONLY with a valid JSON object.' },
    { role: 'user', content: prompt }
  ];

  // Validate grounding per-day; regenerate once on structural failure
  let response = await callGroq(messages, { signal });
  try {
    return validateAndSanitizeDay(response.content, scoredSpots, dayNum, isCircuit ? 'circuit-day' : 'day');
  } catch (err) {
    if (!(err instanceof AIValidationError)) throw err;
    logger.warn(`Day ${dayNum} failed validation (${err.message}), regenerating once...`);
    response = await callGroq(messages, { signal });
    return validateAndSanitizeDay(response.content, scoredSpots, dayNum, isCircuit ? 'circuit-day' : 'day');
  }
}

async function generateItineraryExtras({ tripLength, travelStyle, travelType, season, groupType, travelerCount, startDate, itinerary }) {
  const uniqueDestinations = [...new Set(itinerary.map(d => d.destination).filter(Boolean))];

  const messages = [
    { role: 'system', content: 'You are a professional travel expert. Respond ONLY with a valid JSON object.' },
    {
      role: 'user', content: `Generate smart packing tips, best time to visit, and a budget estimate for a ${tripLength}-day trip.
Style: ${travelStyle}
Type: ${travelType}
Season: ${season}
Travelers: ${travelerCount} (${groupType})
Itinerary summarized:
${itinerary.map(d => `- Day ${d.day}: ${d.destination} (${d.theme})`).join('\n')}

Instructions for Packing, Stays & Experiences:
1. Under "packingTips", generate a structured object considering weather, terrain, difficulty of attractions, and trip duration. It MUST contain "essentialItems", "recommendedItems", and "optionalItems" arrays.
2. Under "localExperiences", generate a dictionary/object for every unique destination in the trip (${JSON.stringify(uniqueDestinations)}). For each destination, provide:
   - "bestLocalFood": best local food/delicacy and where to find it.
   - "localEtiquette": custom/manners to respect in this destination.
   - "hiddenGem": offbeat/lesser-known spot or experience.
3. Under "hostels", generate a list of 2-3 highly social backpacker hostels/homestays and 1-2 vibrant backpacker-centric cafes/meetup hubs for each unique destination. For each stays/hubs, provide:
   - "name": Stays or Cafe/Hub name.
   - "type": "hostel" | "hub"
   - "estimatedPrice": e.g. "₹500/night" or "₹200 avg"
   - "socialRating": social atmosphere rating from 1.0 to 10.0
   - "vibe": brief vibe description e.g. "Cozy & Chill", "Party & Social"
   - "description": why backpackers love it.

Required JSON format:
{
  "packingTips": {
    "essentialItems": ["Sturdy trekking boots", "Rain jacket"],
    "recommendedItems": ["Quick dry towel", "Thermals/Warm layers"],
    "optionalItems": ["Camera lens", "Portable speaker"]
  },
  "localExperiences": {
    "Shillong": {
      "bestLocalFood": "Try Jadoh and Dohneiiong at Trattoria in Police Bazar.",
      "localEtiquette": "Always ask tribal elders before taking portrait photos.",
      "hiddenGem": "Mawryngkhang Bamboo Trail in Wahkhen."
    }
  },
  "hostels": {
    "Shillong": [
      {
        "name": "Bed and Bike Backpackers",
        "type": "hostel",
        "estimatedPrice": "₹450/night",
        "socialRating": 9.2,
        "vibe": "Active & Adventurous",
        "description": "Loved for its bicycle rentals, bonfire nights, and social terrace lounge."
      },
      {
        "name": "The Shillong Cafe & Hub",
        "type": "hub",
        "estimatedPrice": "₹200 avg",
        "socialRating": 8.8,
        "vibe": "Live Music & Social",
        "description": "Vibrant space offering weekly acoustic sessions and indie artist meetups."
      }
    ]
  },
  "bestTimeToVisit": "Oct-Mar",
  "budgetEstimate": {
    "perPersonPerDay": 2500,
    "currency": "INR",
    "breakdown": "Entry: ~₹500, Food: ~₹800, Transport: ~₹400"
  }
}` }
  ];

  try {
    const response = await callGroq(messages);
    return response.content;
  } catch (err) {
    logger.warn('Failed to generate itinerary extras via LLM, falling back:', err.message);
    const fallbackExperiences = {};
    const fallbackHostels = {};
    uniqueDestinations.forEach(dest => {
      fallbackExperiences[dest] = {
        bestLocalFood: "Ask a local host for the best neighborhood eatery.",
        localEtiquette: "Respect local religious and cultural traditions, especially at sacred sites.",
        hiddenGem: "Explore lesser-known walking trails and viewpoints during sunrise."
      };
      fallbackHostels[dest] = [
        {
          name: `${dest} Backpacker Hostel`,
          type: "hostel",
          estimatedPrice: "₹500/night",
          socialRating: 9.0,
          vibe: "Social & Community",
          description: "Famous for its cozy common rooms, local walking tours, and family-style dinners."
        },
        {
          name: `The ${dest} Social Hub`,
          type: "hub",
          estimatedPrice: "₹250 avg",
          socialRating: 8.7,
          vibe: "Acoustic & Artistic",
          description: "Backpacker cafe known for its community board games, travel exchange books, and local tea."
        }
      ];
    });
    return {
      packingTips: {
        essentialItems: ["Comfortable trekking shoes", "Weather-appropriate layers", "Water bottle"],
        recommendedItems: ["Power bank", "Personal toiletries", "First-aid kit"],
        optionalItems: ["Travel camera", "Notebook/pen"]
      },
      localExperiences: fallbackExperiences,
      hostels: fallbackHostels,
      bestTimeToVisit: season === 'winter' ? "Oct-Feb" : "Mar-Jun",
      budgetEstimate: {
        perPersonPerDay: 3000,
        currency: "INR",
        breakdown: "Food: ~₹1000, Stay: ~₹1500, Transport: ~₹500"
      }
    };
  }
}

async function generateItinerarySequentially({ tripLength, travelStyle, travelType, spots, destinations, spotsByDest, startDate, travelerCount, userId, isMultiDest, isCircuit, circuit, travelerDna, signal }, onEvent) {
  const startTime = Date.now();
  const season = getSeason(startDate);
  const groupType = inferGroupType(travelerCount || 1);

  // 1. ANALYZING_DESTINATION (10%)
  onEvent('stage', { currentStage: 'Analyzing Destinations', percentage: 10 });
  await new Promise(resolve => setTimeout(resolve, 300));

  // 2. SCORING_ATTRACTIONS (25%)
  onEvent('stage', { currentStage: 'Scoring Attractions', percentage: 25 });
  await new Promise(resolve => setTimeout(resolve, 300));

  // Determine allocations & day sequence
  const dayDestinationSequence = [];
  const destinationAllocation = {};

  if (isCircuit) {
    const stops = circuit.stops || [];
    const averageStayTimes = stops.map(s => {
      const match = String(s.averageStayTime || "").match(/(\d+)/);
      return match ? parseInt(match[1]) : 2;
    });
    const totalStayTime = averageStayTimes.reduce((sum, val) => sum + val, 0) || 1;

    let allocatedSoFar = 0;
    stops.forEach((s, idx) => {
      const dest = s.destination;
      const dSpots = spotsByDest[dest.id] || [];

      let days = Math.round((averageStayTimes[idx] / totalStayTime) * tripLength);
      if (idx === stops.length - 1) {
        days = tripLength - allocatedSoFar;
      } else {
        days = Math.max(1, Math.min(tripLength - (stops.length - 1 - idx), days));
        allocatedSoFar += days;
      }

      destinationAllocation[dest.name] = days;

      for (let i = 0; i < days; i++) {
        dayDestinationSequence.push({
          day: dayDestinationSequence.length + 1,
          destination: dest.name,
          destinationId: dest.id,
          spots: dSpots,
          clusterIndex: i,
          clusterCount: days,
          isCircuitStop: true,
          recommendedActivities: s.recommendedActivities || []
        });
      }
    });
  } else if (!isMultiDest) {
    let destName = spots[0]?.destinationName || destinations?.[0]?.name;
    const destId = spots[0]?.destinationId || destinations?.[0]?.id || "";

    if (!destName && destId) {
      try {
        const prisma = require('../config/database');
        const dest = await prisma.destination.findUnique({
          where: { id: destId },
          select: { name: true }
        });
        if (dest) {
          destName = dest.name;
        }
      } catch (err) {
        logger.warn('Failed to fetch destination name in generateItinerarySequentially:', err.message);
      }
    }

    if (!destName) {
      destName = "Destination";
    }
    destinationAllocation[destName] = tripLength;
    for (let i = 0; i < tripLength; i++) {
      dayDestinationSequence.push({
        day: i + 1,
        destination: destName,
        destinationId: destId,
        spots: spots,
        clusterIndex: i,
        clusterCount: tripLength
      });
    }
  } else {
    const totalScore = destinations.reduce((sum, d) => {
      const dSpots = spotsByDest[d.id] || [];
      return sum + calculateDestinationScore(dSpots, travelType, startDate);
    }, 0) || 1;

    let allocatedSoFar = 0;
    destinations.forEach((d, idx) => {
      const dSpots = spotsByDest[d.id] || [];
      const score = calculateDestinationScore(dSpots, travelType, startDate);

      let days = Math.round((score / totalScore) * tripLength);
      if (idx === destinations.length - 1) {
        days = tripLength - allocatedSoFar;
      } else {
        days = Math.max(1, Math.min(tripLength - (destinations.length - 1 - idx), days));
        allocatedSoFar += days;
      }

      destinationAllocation[d.name] = {
        allocatedDays: days,
        allocationReason: `${d.name} has a score of ${score}/10 with ${dSpots.length} spots and diverse experience counts.`
      };

      for (let i = 0; i < days; i++) {
        dayDestinationSequence.push({
          day: dayDestinationSequence.length + 1,
          destination: d.name,
          destinationId: d.id,
          spots: dSpots,
          clusterIndex: i,
          clusterCount: days
        });
      }
    });
  }

  // Geo-cluster each destination's spots across its allocated days so every
  // day covers one coherent area (no criss-crossing the destination)
  const clusterCache = new Map();
  for (const dayInfo of dayDestinationSequence) {
    if (!dayInfo.clusterCount || dayInfo.clusterCount <= 1 || (dayInfo.spots || []).length <= 4) continue;
    const cacheKey = `${dayInfo.destinationId}:${dayInfo.clusterCount}`;
    if (!clusterCache.has(cacheKey)) {
      clusterCache.set(cacheKey, assignSpotsToDays(dayInfo.spots, dayInfo.clusterCount));
    }
    const assignments = clusterCache.get(cacheKey);
    dayInfo.spots = assignments[dayInfo.clusterIndex] || dayInfo.spots;
  }

  // Calendar awareness: attach each day's real date and drop spots that are
  // closed on that weekday (e.g. Monday-closed museums on a Monday)
  if (startDate && !Number.isNaN(new Date(startDate).getTime())) {
    const base = new Date(startDate);
    for (const dayInfo of dayDestinationSequence) {
      const dayDate = new Date(base);
      dayDate.setDate(base.getDate() + (dayInfo.day - 1));
      dayInfo.date = dayDate;
      const before = (dayInfo.spots || []).length;
      dayInfo.spots = (dayInfo.spots || []).filter(s => !isSpotClosedOn(s, dayDate));
      if (dayInfo.spots.length < before) {
        logger.info(`[AI] Day ${dayInfo.day}: removed ${before - dayInfo.spots.length} spot(s) closed on ${dayDate.toDateString()}`);
      }
    }
  }

  // 3. OPTIMIZING_ROUTES (40%)
  onEvent('stage', { currentStage: 'Optimizing Routes', percentage: 40 });
  await new Promise(resolve => setTimeout(resolve, 300));

  // Determine Cache Keys
  const destIds = isCircuit
    ? (circuit.stops || []).map(s => s.destinationId).sort()
    : isMultiDest
      ? destinations.map(d => d.id).sort()
      : [spots?.[0]?.destinationId || "single-dest"];

  const spotHash = isMultiDest || isCircuit ? getMultiDestSpotsHash(spotsByDest) : spots.length;

  const cacheKey = generateCacheKey({
    destinationIds: destIds,
    tripLength,
    travelStyle,
    travelType,
    season,
    groupType,
    spotHash,
    dnaHash: getDnaHash(travelerDna),
  });
  logger.info(`AI Cache Key calculated: ${cacheKey}`);
  const partialCacheKey = `${cacheKey}:partial`;

  // Try retrieving cached complete plan
  const cachedComplete = await safeGet(cacheKey);
  if (cachedComplete) {
    logger.info('AI Progressive Stream: Found complete cached itinerary.');
    const parsed = typeof cachedComplete === 'object' ? cachedComplete : JSON.parse(cachedComplete);
    parsed._cacheHit = true;

    // Simulate streaming the complete cached days instantly
    for (let i = 0; i < parsed.itinerary.length; i++) {
      const day = parsed.itinerary[i];
      onEvent('day_ready', day);
      onEvent(`DAY_${day.day}_READY`, day);
    }
    return parsed;
  }

  // Retrieve partial cache for Failure Recovery
  const cachedPartial = await safeGet(partialCacheKey);
  let partialItinerary = cachedPartial ? (typeof cachedPartial === 'object' ? cachedPartial : JSON.parse(cachedPartial))
    : { itinerary: [], destinationAllocation };

  const itinerary = [];

  // 4. BUILDING_ITINERARY (50% - 85%)
  for (let i = 1; i <= tripLength; i++) {
    // Stop generating (and paying for tokens) if the client disconnected
    if (signal?.aborted) {
      throw Object.assign(new Error('AI generation aborted by client.'), { aborted: true });
    }

    const stagePercent = Math.round(40 + (i / tripLength) * 45);
    onEvent('stage', { currentStage: `Building Day ${i}`, percentage: stagePercent });

    const existingDay = partialItinerary.itinerary?.find(d => d.day === i);
    if (existingDay) {
      logger.info(`AI Failure Recovery: Restored Day ${i} from cache.`);
      itinerary.push(existingDay);
      onEvent('day_ready', existingDay);
      onEvent(`DAY_${i}_READY`, existingDay);
      continue;
    }

    const dayInfo = dayDestinationSequence[i - 1];
    const lastDayInfo = i > 1 ? dayDestinationSequence[i - 2] : null;
    const isTransitDay = lastDayInfo !== null && lastDayInfo.destination !== dayInfo.destination;

    const generatedDay = await generateItineraryDay(
      i,
      dayInfo,
      itinerary,
      isTransitDay,
      lastDayInfo ? lastDayInfo.destination : null,
      travelStyle,
      travelType,
      season,
      groupType,
      travelerCount,
      startDate,
      isCircuit,
      travelerDna,
      signal
    );

    itinerary.push(generatedDay);

    // Save partial progress
    partialItinerary.itinerary = itinerary;
    await safeSet(partialCacheKey, JSON.stringify(partialItinerary), CACHE_TTL);

    onEvent('day_ready', generatedDay);
    onEvent(`DAY_${i}_READY`, generatedDay);
  }

  // 5. GENERATING_LOCAL_TIPS (90%)
  onEvent('stage', { currentStage: 'Generating Local Tips', percentage: 90 });
  const extras = await generateItineraryExtras({
    tripLength,
    travelStyle,
    travelType,
    season,
    groupType,
    travelerCount,
    startDate,
    itinerary
  });

  // 6. FINALIZING_PLAN (100%)
  onEvent('stage', { currentStage: 'Finalizing Plan', percentage: 100 });

  const finalResult = {
    destinationAllocation,
    itinerary,
    packingTips: extras.packingTips || [],
    localExperiences: extras.localExperiences || null,
    hostels: extras.hostels || null,
    bestTimeToVisit: extras.bestTimeToVisit || "",
    budgetEstimate: extras.budgetEstimate || null,
    _meta: {
      model: "openai/gpt-oss-120b",
      latencyMs: Date.now() - startTime
    }
  };

  // Cache completed plan, cleanup partial cache
  await safeSet(cacheKey, JSON.stringify(finalResult), CACHE_TTL);
  await safeDel(partialCacheKey).catch(() => { });

  return finalResult;
}

async function generateItineraryStream(params, onEvent) {
  return await generateItinerarySequentially(
    { ...params, isCircuit: false },
    onEvent
  );
}
// Residual cleanup completed

// ─── Legacy: arrangeItinerary (backward compat) ──────────────────────────

async function arrangeItinerary(days, spots) {
  const result = await generateSmartItinerary({
    tripLength: days,
    travelStyle: 'Balanced',
    travelType: 'Adventure',
    spots,
  });

  // Transform new format to legacy format
  const legacy = {};
  if (result.itinerary) {
    result.itinerary.forEach(day => {
      const dayKey = `day${day.day}`;
      legacy[dayKey] = {};
      for (const [slot, data] of Object.entries(day.slots)) {
        legacy[dayKey][slot] = typeof data === 'string' ? data : data.spot;
      }
    });
  }
  return legacy;
}

async function getVirtualGuideAdvice({ spotName, spotDescription, travelerCount = 1, travelStyle = 'Balanced' }) {
  const groupType = inferGroupType(travelerCount);
  const messages = [
    {
      role: 'system',
      content: `You are a street-smart local backpacker friend guiding your best buddy. 
Your tone is warm, highly informal, enthusiastic, and loaded with street-smart local wisdom.
Avoid boring, generic tourist guidebook jargon. Talk like a real friend.
Provide one killer local secret, hack, or recommendation (e.g., local foods nearby, best bargaining tips, entry hacks, hidden angles, or timing secrets).

Rules:
1. Output MUST be a valid JSON object with exactly two fields: "advice" and "packingTip".
2. "advice": Max 2 sentences. Sound like a passionate, street-smart local friend (e.g. "Listen, skip the main ticket counter and grab X around the corner...", "Make sure to tell the auto-driver ₹50 max, and grab the spicy potato buns from the uncle on the left!").
3. "packingTip": 3-5 words on what to pack (e.g. "Comfort shoes & Cash", "Raincoat & Extra socks").
Do not include any other text or markdown wrappers.`
    },
    {
      role: 'user',
      content: `Spot: ${spotName}\nDescription: ${spotDescription}\nTraveler Context: ${groupType}, ${travelStyle} style.`
    }
  ];

  try {
    const { content } = await callGroq(messages);
    return {
      advice: content.advice || "Enjoy your visit! It's one of the best spots in the city.",
      packingTip: content.packingTip || "Camera & Comfort Shoes"
    };
  } catch (error) {
    logger.error('getVirtualGuideAdvice error:', error);
    return {
      advice: "Enjoy your visit! It's one of the best spots in the city.",
      packingTip: "Camera & Essentials"
    };
  }
}

function buildCircuitPrompt({ tripLength, travelStyle, travelType, circuit, spotsByDest, season, groupType, travelerCount, travelerDna }) {
  let destDetails = '';
  const stops = circuit.stops || [];

  for (const stop of stops) {
    const dest = stop.destination;
    const spots = spotsByDest[dest.id] || [];

    // Score spots based on user's travelType
    const scoredSpots = spots.map(s => {
      const tagsMatch = getSpotMatchingTagsCount(s, travelType);
      const score = Math.min(10, (s.priorityScore || 5) + (tagsMatch * 2));
      return { ...s, dynamicScore: score };
    }).sort((a, b) => b.dynamicScore - a.dynamicScore);

    destDetails += `\n📍 STOP #${stop.stopOrder}: ${dest.name} (Recommended Stay: ${stop.averageStayTime}, Sensitive to: ${stop.weatherSensitivity || 'None'}):\n`;
    destDetails += `  - Recommended Activities: ${JSON.stringify(stop.recommendedActivities || [])}\n`;
    if (stop.travelTimeToNextStop > 0) {
      destDetails += `  - Transport to next stop: ${stop.travelTimeToNextStop} mins via ${JSON.stringify(stop.transportOptions || [])}\n`;
    }
    destDetails += `  - Available spots to schedule:\n`;
    destDetails += scoredSpots.map(s => {
      let detail = `    * "${s.name}" [${s.type}]`;
      detail += ` | Duration: ${s.visitDurationMinutes || 60}min`;
      detail += ` | Priority: ${s.dynamicScore}/10`;
      detail += ` | Best: ${s.recommendedVisitSlot || 'anytime'}`;
      if (s.aiSummary) detail += `\n      ${s.aiSummary}`;
      return detail;
    }).join('\n');
    destDetails += '\n';
  }

  return `Create a personalized ${tripLength}-day itinerary strictly anchored on the backpacker circuit: "${circuit.circuitName}".
  
Backpacker Circuit Stops (must visit in this exact sequence):
${stops.map(st => `  Stop #${st.stopOrder}. ${st.destination.name} (Stay Time: ${st.averageStayTime})`).join('\n')}

User Travel Parameters:
- Trip Length: ${tripLength} days
- Travel Style: ${travelStyle} (${travelStyle === 'Relaxed' ? 'max 2-3 spots/day total, strict limit of maximum 1 spot per slot (morning/afternoon/evening), generous downtime' : travelStyle === 'Packed' ? 'maximize sightseeing, 4-5+ spots/day total, multiple spots per slot allowed (e.g. 2-3 spots per slot in morning or afternoon if durations are short)' : 'moderate pace, 3-4 spots/day total, 1-2 spots per slot allowed'})
- Travel Type: ${normalizeTravelType(travelType)}
- Season: ${season}
- Group Context: ${groupType} (${travelerCount} people)
${buildDnaPromptBlock(travelerDna)}

Circuit Stop Details & Available Spots:
${destDetails}

Rules for Circuit Itinerary Generation:
1. STRICT SEQUENCE: The itinerary days must transition from Stop 1 to Stop 2 and so on. Do NOT mix destinations on the same day or ping-pong back and forth. All days allocated to a destination must be contiguous.
2. SMART DAY ALLOCATION: Allocate the ${tripLength} days among the destinations in the circuit. Follow the "Stay Time" proportions when possible.
   For example, if Stop 1 is 3 days and Stop 2 is 3 days:
   - A 5-day trip should split: e.g. Day 1-2 Stop 1, Day 3-5 Stop 2.
   - A 3-day trip should split: e.g. Day 1 Stop 1, Day 2-3 Stop 2.
3. TRANSIT DAYS: On a day where the traveler transitions from one stop to the next, specify the "morning" slot for transit, write a helpful "travelNote" detailing the transport options, and start scheduling spots from the "afternoon" slot.
4. SPOT USAGE: Schedule spots ONLY from the "Available spots" listed under each destination. Match their names exactly. Do NOT schedule Stop 1 spots when the traveler is in Stop 1 context if the traveler has moved to Stop 2.
5. CIRCUIT ACTIVITIES: Prioritize scheduling the "Recommended Activities" for each circuit stop.
6. JSON STRUCTURE: Ensure all slots (morning, afternoon, evening) are JSON arrays of spot objects.
   - **Context-Aware Tips & Confidence Score**: Inside each spot block, instead of a plain string, you MUST generate a practical, context-aware "tip" object containing "text", "confidence" ("High"|"Medium"|"Low"), and "sourceType" ("local_insight"|"community_report"|"seasonal_pattern").
7. **Smart Packing & Local Experiences**:
   - At the end, provide "packingTips", "bestTimeToVisit", and "localExperiences".
   - The "packingTips" MUST be a structured object considering weather, terrain, difficulty, and duration, categorized into "essentialItems", "recommendedItems", and "optionalItems" lists.
   - The "localExperiences" MUST contain local guide details for each unique destination in the circuit including "bestLocalFood", "localEtiquette", and "hiddenGem".

Required JSON format:
{
  "dayAllocation": {
    "Destination Name 1": 3,
    "Destination Name 2": 2
  },
  "itinerary": [
    {
      "day": 1,
      "destination": "Destination Name",
      "theme": "Day Theme",
      "reasoning": "Explain spot placement for this day",
      "travelNote": "Transit info if moving to a new stop, otherwise null",
      "slots": {
        "morning": [
          {
            "spot": "Exact Spot Name",
            "tip": {
              "text": "Backpacker tip",
              "confidence": "High",
              "sourceType": "local_insight"
            },
            "alternative": "Alt spot"
          }
        ],
        "afternoon": [
          {
            "spot": "Exact Spot Name",
            "tip": {
              "text": "Backpacker tip",
              "confidence": "Medium",
              "sourceType": "community_report"
            },
            "alternative": "Alt spot"
          }
        ],
        "evening": [
          {
            "spot": "Exact Spot Name",
            "tip": {
              "text": "Backpacker tip",
              "confidence": "Low",
              "sourceType": "seasonal_pattern"
            },
            "alternative": "Alt spot"
          }
        ]
      }
    }
  ],
  "packingTips": {
    "essentialItems": ["item 1", "item 2"],
    "recommendedItems": ["item 3"],
    "optionalItems": ["item 4"]
  },
  "localExperiences": {
    "Destination Name 1": {
      "bestLocalFood": "Try the unique street food here.",
      "localEtiquette": "Politely ask before photographing.",
      "hiddenGem": "The secret waterfall behind the main valley."
    }
  },
  "bestTimeToVisit": "Oct-Mar",
  "budgetEstimate": {
    "perPersonPerDay": 2500,
    "currency": "INR",
    "breakdown": "Entry: ~₹500, Food: ~₹800, Transport: ~₹400"
  }
}`;
}

async function generateCircuitItinerary({ tripLength, travelStyle, travelType, circuit, spotsByDest, startDate, travelerCount, userId, travelerDna }) {
  const season = getSeason(startDate);
  const groupType = inferGroupType(travelerCount || 1);

  // Calculate a hash of all spots across all stops in the circuit
  const allSpots = [];
  for (const destId in spotsByDest) {
    allSpots.push(...(spotsByDest[destId] || []));
  }
  const spotHash = getSpotsHash(allSpots);

  const cacheKey = `ai:circuit:${circuit.id}:${tripLength}:${travelStyle}:${normalizeTravelType(travelType)}:${season}:${groupType}:${spotHash}:${getDnaHash(travelerDna) || 'nodna'}`;

  // Check cache
  const cached = await safeGet(cacheKey);
  if (cached) {
    logger.info('AI Circuit Cache HIT');
    const parsed = typeof cached === 'object' ? cached : JSON.parse(cached);
    parsed._cacheHit = true;
    return parsed;
  }

  const messages = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: buildCircuitPrompt({ tripLength, travelStyle, travelType, circuit, spotsByDest, season, groupType, travelerCount: travelerCount || 1, travelerDna }) },
  ];

  const { content, meta } = await callGroqValidated(messages, {
    userId,
    params: { tripLength, travelStyle, travelType, circuitId: circuit.id },
    validate: (c) => validateAndSanitizeItinerary(c, allSpots, { tripLength, context: 'circuit' }),
  });

  // Cache (only validated content is cached)
  await safeSet(cacheKey, JSON.stringify(content), CACHE_TTL);

  content._meta = meta;
  return content;
}

async function generateCircuitItineraryStream(params, onEvent) {
  return await generateItinerarySequentially(
    { ...params, isCircuit: true },
    onEvent
  );
}

module.exports = {
  MODEL_CHAIN,
  TOOL_CAPABLE_MODELS,
  supportsToolCalling,
  filterToolCapableModels,
  SEARCH_NEARBY_TOOL,
  arrangeItinerary,
  generateSmartItinerary,
  generateMultiDestItinerary,
  generateItineraryStream,
  getVirtualGuideAdvice,
  callGroq,
  callGroqChatWithTools,
  executeConciergeTool,
  CONCIERGE_TOOLS,
  buildDnaPromptBlock,
  generateCircuitItinerary,
  generateCircuitItineraryStream,
  generateCacheKey,
  computeGeoClusters,
  assignSpotsToDays,
};
