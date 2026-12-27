const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const expenseController = require('../controllers/expense.controller');

router.use(authMiddleware);

// POST /trips/:tripId/expenses - Add manual expense
router.post('/trips/:tripId/expenses', expenseController.createExpense);

// GET /trips/:tripId/expenses - List trip expenses
router.get('/trips/:tripId/expenses', expenseController.listExpenses);

// GET /trips/:tripId/balances - Splitwise-style member balances + settle-up plan
router.get('/trips/:tripId/balances', expenseController.getBalances);

// POST /expenses/scan - AI receipt scan
router.post('/expenses/scan', expenseController.scanReceipt);

// DELETE /expenses/:id - Delete an expense
router.delete('/expenses/:id', expenseController.deleteExpense);

module.exports = router;
