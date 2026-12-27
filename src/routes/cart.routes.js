const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth.middleware');
const {
  getCart,
  addToCart,
  updateCartItem,
  removeFromCart,
  checkoutCart,
} = require('../controllers/cart.controller');

// Marketplace cart & checkout are open to all authenticated users (including Free tier)
router.use(authenticate);

router.get('/', getCart);
router.post('/', addToCart);
router.patch('/:id', updateCartItem);
router.delete('/:id', removeFromCart);
router.post('/checkout', checkoutCart);

module.exports = router;
