const expenseService = require('../services/expense.service');
const logger = require('../utils/logger');

async function createExpense(req, res) {
  try {
    const { tripId } = req.params;
    const userId = req.user.id;
    const expenseData = { ...req.body, tripId, userId };
    
    const expense = await expenseService.addExpense(expenseData);
    return res.status(201).json(expense);
  } catch (error) {
    logger.error('createExpense error:', error);
    return res.status(500).json({ error: 'Failed to create expense.' });
  }
}

async function listExpenses(req, res) {
  try {
    const { tripId } = req.params;
    const expenses = await expenseService.getTripExpenses(tripId);
    return res.status(200).json(expenses);
  } catch (error) {
    logger.error('listExpenses error:', error);
    return res.status(500).json({ error: 'Failed to fetch expenses.' });
  }
}

async function scanReceipt(req, res) {
  try {
    const { receiptText } = req.body;
    if (!receiptText) return res.status(400).json({ error: 'Missing receipt text.' });

    const data = await expenseService.scanReceiptAI(receiptText);
    return res.status(200).json(data);
  } catch (error) {
    logger.error('scanReceipt error:', error);
    return res.status(500).json({ error: 'Failed to scan receipt.' });
  }
}

module.exports = {
  createExpense,
  listExpenses,
  scanReceipt
};
