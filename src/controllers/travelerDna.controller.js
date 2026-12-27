const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const dnaService = require('../services/travelerDna.service');

async function getQuiz(req, res) {
  try {
    const version = await prisma.travelerDNAQuizVersion.findFirst({
      where: { isActive: true },
      include: {
        TravelerDNAQuestion: {
          orderBy: { order: 'asc' },
          include: {
            TravelerDNAAnswerOption: {
              orderBy: { order: 'asc' },
              select: { id: true, label: true, emoji: true } // Hide weights from frontend
            }
          }
        }
      }
    });

    if (!version) {
      return res.status(404).json({ error: 'No active quiz version found' });
    }

    const formattedVersion = {
      ...version,
      questions: version.TravelerDNAQuestion.map(q => ({
        ...q,
        options: q.TravelerDNAAnswerOption
      }))
    };
    delete formattedVersion.TravelerDNAQuestion;

    res.json({ version: formattedVersion });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
}

async function getMyProfile(req, res) {
  try {
    const profile = await prisma.travelerDNAProfile.findFirst({
      where: { userId: req.user.userId, isCurrent: true },
      include: {
        quizVersion: { select: { version: true, title: true } }
      }
    });

    res.json({ profile });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
}

async function getHistory(req, res) {
  try {
    const profiles = await prisma.travelerDNAProfile.findMany({
      where: { userId: req.user.userId },
      orderBy: { createdAt: 'desc' },
      include: {
        quizVersion: { select: { version: true, title: true } }
      }
    });

    res.json({ profiles });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
}

async function completeQuiz(req, res) {
  try {
    const { answers } = req.body;
    // answers format: [{ questionId, answerOptionId }]
    
    if (!answers || !Array.isArray(answers) || answers.length === 0) {
      return res.status(400).json({ error: 'Invalid answers array' });
    }

    const profile = await dnaService.calculateProfile(req.user.userId, answers);

    res.status(201).json({ profile });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to calculate DNA' });
  }
}

// ADMIN ENDPOINTS

async function getAnalytics(req, res) {
  try {
    const totalUsers = await prisma.user.count();
    const profiles = await prisma.travelerDNAProfile.findMany({ where: { isCurrent: true } });
    
    const completedCount = profiles.length;
    const completionRate = totalUsers > 0 ? (completedCount / totalUsers) * 100 : 0;

    const archetypeCounts = {};
    profiles.forEach(p => {
      archetypeCounts[p.primaryArchetype] = (archetypeCounts[p.primaryArchetype] || 0) + 1;
    });

    res.json({
      totalUsers,
      completedCount,
      completionRate,
      archetypeDistribution: archetypeCounts
    });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
}

async function getUserDna(req, res) {
  try {
    const profile = await prisma.travelerDNAProfile.findFirst({
      where: { userId: req.params.userId, isCurrent: true },
      include: {
        TravelerDNAAnswer: {
          include: {
            TravelerDNAAnswerOption: true
          }
        }
      }
    });
    res.json({ profile });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
}

module.exports = {
  getQuiz,
  getMyProfile,
  getHistory,
  completeQuiz,
  getAnalytics,
  getUserDna
};
