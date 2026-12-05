const router = require('express').Router();
const controller = require('../controllers/transactionController');
const { protect, access, recordsAccess } = require('../middleware/authMiddleware');
router.use(protect);
router.post('/', access('cashier'), controller.createSale);
router.post('/offline', access('cashier'), controller.createOfflineSale);
router.get('/', recordsAccess('transactions'), controller.getTransactions);
router.get('/:id', access('cashier', 'returns', 'records', 'records:transactions'), controller.getTransaction);
module.exports = router;
