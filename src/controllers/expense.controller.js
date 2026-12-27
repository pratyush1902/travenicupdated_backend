const expenseService = require('../services/expense.service');
const logger = require('../utils/logger');
const prisma = require('../config/database');

async function verifyTripAccess(tripId, userId, role) {
  if (role === 'ADMIN') return true;
  const trip = await prisma.trip.findFirst({
    where: {
      id: tripId,
      OR: [{ userId }, { members: { some: { userId } } }],
    },
    select: { id: true },
  });
  return !!trip;
}

async function createExpense(req, res) {
  try {
    const { tripId } = req.params;
    const userId = req.user.userId;

    const hasAccess = await verifyTripAccess(tripId, userId, req.user.role);
    if (!hasAccess) {
      return res.status(403).json({ error: 'Access denied: You are not authorized for this trip.' });
    }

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
    const userId = req.user.userId;

    const hasAccess = await verifyTripAccess(tripId, userId, req.user.role);
    if (!hasAccess) {
      return res.status(403).json({ error: 'Access denied: You are not authorized for this trip.' });
    }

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

async function getBalances(req, res) {
  try {
    const { tripId } = req.params;
    const userId = req.user.userId;

    // Only trip members may see balances
    const prisma = require('../config/database');
    const trip = await prisma.trip.findFirst({
      where: { id: tripId, OR: [{ userId }, { members: { some: { userId } } }] },
      select: { id: true },
    });
    if (!trip) return res.status(404).json({ error: 'Trip not found or access denied.' });

    const balances = await expenseService.getTripBalances(tripId);
    return res.status(200).json(balances);
  } catch (error) {
    logger.error('getBalances error:', error);
    return res.status(500).json({ error: 'Failed to compute balances.' });
  }
}

async function deleteExpense(req, res) {
  try {
    const { id } = req.params;
    const userId = req.user.userId;
    const prisma = require('../config/database');

    const expense = await prisma.expense.findUnique({
      where: { id },
      include: { trip: true }
    });

    if (!expense) return res.status(404).json({ error: 'Expense not found.' });
    if (expense.userId !== userId && expense.trip.userId !== userId && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access denied.' });
    }

    await prisma.expense.delete({ where: { id } });
    return res.status(200).json({ success: true, message: 'Expense deleted.' });
  } catch (error) {
    logger.error('deleteExpense error:', error);
    return res.status(500).json({ error: 'Failed to delete expense.' });
  }
}

module.exports = {
  createExpense,
  listExpenses,
  scanReceipt,
  getBalances,
  deleteExpense
};
