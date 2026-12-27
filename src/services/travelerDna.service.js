const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { v4: uuidv4 } = require('uuid');
const aiService = require('./ai.service'); // for calling groq directly if possible, or just raw fetch
const { getGroqChatCompletion } = require('./ai.service'); // Assuming this exists or similar

const CORE_DIMENSIONS = [
  'adventure', 'nature', 'culture', 'social', 'food',
  'relaxation', 'luxury', 'budgetSensitivity', 'spontaneity',
  'planning', 'pace', 'comfort', 'offbeat', 'nightlife',
  'localExperience', 'photography'
];

// Fallback logic if AI fails
const ARCHETYPES = [
  { id: 'BACKPACKING_EXPLORER', trait: 'budgetSensitivity' },
  { id: 'OFFBEAT_HUNTER', trait: 'offbeat' },
  { id: 'ADVENTURE_CHASER', trait: 'adventure' },
  { id: 'SLOW_TRAVELER', trait: 'relaxation' },
  { id: 'CULTURE_CONNECTOR', trait: 'culture' },
  { id: 'SOCIAL_NOMAD', trait: 'social' },
  { id: 'FOOD_TRAILBLAZER', trait: 'food' },
  { id: 'COMFORT_SEEKER', trait: 'comfort' },
  { id: 'LUXURY_ESCAPIST', trait: 'luxury' },
  { id: 'NATURE_SOUL', trait: 'nature' },
  { id: 'WEEKEND_BENDER', trait: 'nightlife' },
  { id: 'BALANCED_EXPLORER', trait: 'planning' }
];

async function calculateProfile(userId, answersArray) {
  // 1. Fetch options to get weights
  const optionIds = answersArray.map(a => a.answerOptionId);
  const options = await prisma.travelerDNAAnswerOption.findMany({
    where: { id: { in: optionIds } }
  });

  // 2. Aggregate raw scores
  const rawScores = {};
  CORE_DIMENSIONS.forEach(dim => rawScores[dim] = 0);

  options.forEach(opt => {
    const weights = opt.signalWeights;
    if (weights) {
      Object.keys(weights).forEach(key => {
        if (rawScores[key] !== undefined) {
          rawScores[key] += weights[key];
        }
      });
    }
  });

  // 3. Normalize to 0-100 (Max possible raw score from 15 questions is around 100-150 depending on weights)
  // We'll use a soft sigmoid or simple bounded normalization
  const normalizedScores = {};
  CORE_DIMENSIONS.forEach(dim => {
    // Basic clamping and shifting. Assume raw ranges from -50 to +100
    // formula: 50 + (raw * 1.5), clamped 0-100
    let score = 50 + (rawScores[dim] * 1.5);
    score = Math.max(0, Math.min(100, Math.round(score)));
    normalizedScores[dim] = score;
  });

  // 4. Try AI Interpretation
  let reportData;
  let modelUsed = 'groq-llama3-70b-8192';

  try {
    reportData = await generateAIReport(normalizedScores);
  } catch (err) {
    console.error('AI DNA Interpretation failed, using deterministic fallback', err);
    reportData = generateFallbackReport(normalizedScores);
    modelUsed = 'DETERMINISTIC_FALLBACK';
  }

  // 5. Get active quiz version
  const activeVersion = await prisma.travelerDNAQuizVersion.findFirst({
    where: { isActive: true }
  });

  // 6. Invalidate old current profiles
  await prisma.travelerDNAProfile.updateMany({
    where: { userId, isCurrent: true },
    data: { isCurrent: false }
  });

  // 7. Save new Profile
  const profile = await prisma.travelerDNAProfile.create({
    data: {
      id: uuidv4(),
      userId,
      primaryArchetype: reportData.primaryArchetype,
      secondaryArchetype: reportData.secondaryArchetype,
      scores: normalizedScores,
      report: reportData,
      quizVersionId: activeVersion.id,
      aiModel: modelUsed,
      isCurrent: true,
      updatedAt: new Date(),
      TravelerDNAAnswer: {
        create: answersArray.map(a => ({
          id: uuidv4(),
          questionId: a.questionId,
          answerOptionId: a.answerOptionId
        }))
      }
    }
  });

  return profile;
}

async function generateAIReport(scores) {
  // Use Groq API or raw fetch if we don't have the aiService method handy
  // We will assume ai.service has getGroqChatCompletion, but let's just do a raw fetch to be safe since we don't want to break if it was refactored
  
  const systemPrompt = `You are Travenic's Expert Traveler DNA Analyzer. 
Given a traveler's 0-100 preference scores across various dimensions, output a strict JSON interpreting their travel style.
Archetypes must be chosen from: BACKPACKING_EXPLORER, OFFBEAT_HUNTER, ADVENTURE_CHASER, SLOW_TRAVELER, CULTURE_CONNECTOR, SOCIAL_NOMAD, FOOD_TRAILBLAZER, COMFORT_SEEKER, LUXURY_ESCAPIST, NATURE_SOUL, WEEKEND_BENDER, BALANCED_EXPLORER.

Output ONLY valid JSON matching this structure:
{
  "primaryArchetype": "...",
  "secondaryArchetype": "...",
  "headline": "A short 1 sentence summary of their style.",
  "summary": "2-3 sentences explaining how they travel.",
  "travelStyle": ["tag1", "tag2", "tag3", "tag4"],
  "loves": ["thing1", "thing2", "thing3"],
  "avoids": ["thing1", "thing2"],
  "idealTrip": {
    "pace": "...",
    "budget": "...",
    "socialLevel": "...",
    "planningLevel": "..."
  },
  "recommendationTags": ["tag1", "tag2"]
}`;

  const userPrompt = `Scores: ${JSON.stringify(scores)}`;

  // Here we would normally call Groq. Let's mock a timeout/fetch for safety in this script, or use standard fetch:
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error("No GROQ API Key");

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: 'llama3-70b-8192',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      response_format: { type: "json_object" },
      temperature: 0.1
    })
  });

  if (!response.ok) throw new Error('Groq API Error');
  
  const data = await response.json();
  const content = data.choices[0].message.content;
  return JSON.parse(content);
}

function generateFallbackReport(scores) {
  // Sort dimensions by highest score
  const sorted = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  
  // Find highest archetype trait
  const topTraits = sorted.slice(0, 3).map(s => s[0]);
  
  let primary = ARCHETYPES.find(a => a.trait === topTraits[0]) || ARCHETYPES[0];
  let secondary = ARCHETYPES.find(a => a.trait === topTraits[1] && a.id !== primary.id) || ARCHETYPES[1];

  return {
    primaryArchetype: primary.id,
    secondaryArchetype: secondary.id,
    headline: "You travel to find unique experiences tailored to your dominant traits.",
    summary: "Your profile indicates a strong preference for " + topTraits[0] + " and " + topTraits[1] + ". You enjoy trips that cater to these specific elements while remaining flexible.",
    travelStyle: [topTraits[0], topTraits[1], "Flexible", "Balanced"],
    loves: ["Exploring new places", "Tailored experiences"],
    avoids: ["Places that clash with your style", "Generic tours"],
    idealTrip: {
      pace: "Balanced",
      budget: "Value Conscious",
      socialLevel: "Moderate",
      planningLevel: "Flexible"
    },
    recommendationTags: topTraits
  };
}

module.exports = {
  calculateProfile,
  generateFallbackReport
};
