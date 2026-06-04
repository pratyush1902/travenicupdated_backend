const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth.middleware');
const cartController = require('../controllers/cart.controller');

// ─── Cart Routes ─────────────────────────────────────────

/** Get all items in the current user's cart */
router.get('/', authenticate, cartController.getCart);

/** Add an item to the cart */
router.post('/', authenticate, cartController.addToCart);

/** Remove an item from the cart */
router.delete('/:id', authenticate, cartController.removeFromCart);

/** Update a cart item (e.g. quantity) */
router.patch('/:id', authenticate, cartController.updateCartItem);

/** Checkout a specific trip's cart */
router.post('/checkout', authenticate, cartController.checkoutCart);

module.exports = router;
