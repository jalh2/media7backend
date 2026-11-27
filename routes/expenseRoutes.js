const router = require('express').Router();
const controller = require('../controllers/expenseController');
const { protect, access } = require('../middleware/authMiddleware');
router.use(protect, access('expense'));
router.get('/', controller.getExpenses);
router.post('/', controller.createExpense);
module.exports = router;
