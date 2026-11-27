const router = require('express').Router();
const controller = require('../controllers/transactionController');
const { protect, access } = require('../middleware/authMiddleware');
router.use(protect);
router.post('/', access('cashier'), controller.createSale);
router.post('/offline', access('cashier'), controller.createOfflineSale);
router.get('/', access('records'), controller.getTransactions);
router.get('/:id', access('cashier', 'returns', 'records', 'credit'), controller.getTransaction);
module.exports = router;
