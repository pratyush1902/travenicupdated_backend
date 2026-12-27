const prisma = require('../config/database');
const logger = require('../utils/logger');
const { callGroq } = require('./ai.service');

async function addExpense({ tripId, userId, title, amount, category, merchant, date, currency = 'INR', splitAmong, receiptUrl }) {
  try {
    return await prisma.expense.create({
      data: {
        tripId,
        userId,
        title,
        amount,
        category,
        merchant,
        date: date ? new Date(date) : new Date(),
        currency,
        splitAmong: Array.isArray(splitAmong) ? splitAmong : [],
        receiptUrl: receiptUrl || null
      }
    });
  } catch (error) {
    logger.error('Error adding expense:', error);
    throw error;
  }
}

/**
 * Splitwise-style balances: each expense is split equally among its
 * splitAmong participants (default: all trip members). Returns per-member
 * net balances and a minimal who-pays-whom settlement plan.
 */
async function getTripBalances(tripId) {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: {
      user: { select: { id: true, fullName: true, avatarUrl: true } },
      members: { include: { user: { select: { id: true, fullName: true, avatarUrl: true } } } },
    },
  });
  if (!trip) return null;

  // Trip members = owner + TripMember users (deduped)
  const memberMap = new Map();
  memberMap.set(trip.user.id, trip.user);
  for (const m of trip.members) {
    if (m.user) memberMap.set(m.user.id, m.user);
  }
  const memberIds = [...memberMap.keys()];

  const expenses = await prisma.expense.findMany({ where: { tripId } });

  const balances = Object.fromEntries(memberIds.map(id => [id, 0]));
  for (const expense of expenses) {
    const declared = Array.isArray(expense.splitAmong) ? expense.splitAmong.filter(id => memberMap.has(id)) : [];
    const participants = declared.length > 0 ? declared : memberIds;
    const share = expense.amount / participants.length;

    if (balances[expense.userId] !== undefined) balances[expense.userId] += expense.amount;
    for (const pid of participants) {
      if (balances[pid] !== undefined) balances[pid] -= share;
    }
  }

  // Greedy settlement: largest debtor pays largest creditor
  const debtors = [];
  const creditors = [];
  for (const [id, bal] of Object.entries(balances)) {
    const rounded = Math.round(bal * 100) / 100;
    if (rounded < -0.01) debtors.push({ id, amount: -rounded });
    else if (rounded > 0.01) creditors.push({ id, amount: rounded });
  }
  debtors.sort((a, b) => b.amount - a.amount);
  creditors.sort((a, b) => b.amount - a.amount);

  const settlements = [];
  let d = 0, c = 0;
  while (d < debtors.length && c < creditors.length) {
    const pay = Math.min(debtors[d].amount, creditors[c].amount);
    settlements.push({
      from: debtors[d].id,
      to: creditors[c].id,
      amount: Math.round(pay * 100) / 100,
    });
    debtors[d].amount -= pay;
    creditors[c].amount -= pay;
    if (debtors[d].amount < 0.01) d++;
    if (creditors[c].amount < 0.01) c++;
  }

  const memberInfo = (id) => {
    const u = memberMap.get(id);
    return { id, name: u?.fullName || 'Traveler', avatarUrl: u?.avatarUrl || null };
  };

  return {
    totalSpend: Math.round(expenses.reduce((s, e) => s + e.amount, 0) * 100) / 100,
    currency: expenses[0]?.currency || 'INR',
    members: memberIds.map(id => ({
      ...memberInfo(id),
      balance: Math.round(balances[id] * 100) / 100, // + is owed money, - owes money
    })),
    settlements: settlements.map(s => ({ from: memberInfo(s.from), to: memberInfo(s.to), amount: s.amount })),
  };
}

async function getTripExpenses(tripId) {
  try {
    return await prisma.expense.findMany({
      where: { tripId },
      orderBy: { date: 'desc' }
    });
  } catch (error) {
    logger.error('Error fetching expenses:', error);
    throw error;
  }
}

async function scanReceiptAI(receiptText) {
  try {
    const messages = [
      {
        role: 'system',
        content: 'You are an AI expense manager. Extract the merchant name, total amount, currency, and category (Food, Transport, Activity, Shopping, Other) from the receipt text provided. Return a JSON object.'
      },
      {
        role: 'user',
        content: `Extract expense data from this receipt text: "${receiptText}"`
      }
    ];

    const { content } = await callGroq(messages);
    return {
      merchant: content.merchant || "Unknown Merchant",
      amount: content.amount || 0,
      currency: content.currency || "INR",
      category: content.category || "Other",
      title: content.title || `Expense at ${content.merchant || 'Merchant'}`
    };
  } catch (error) {
    logger.error('scanReceiptAI error:', error);
    return {
      merchant: "Recent Merchant",
      amount: 100,
      currency: "INR",
      category: "Other",
      title: "New Expense"
    };
  }
}

module.exports = {
  addExpense,
  getTripExpenses,
  getTripBalances,
  scanReceiptAI
};
