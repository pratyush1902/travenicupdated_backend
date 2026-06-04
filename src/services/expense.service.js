const prisma = require('../config/database');
const logger = require('../utils/logger');
const { callGroq } = require('./ai.service');

async function addExpense({ tripId, userId, title, amount, category, merchant, date, currency = 'INR' }) {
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
        currency
      }
    });
  } catch (error) {
    logger.error('Error adding expense:', error);
    throw error;
  }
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
  scanReceiptAI
};
