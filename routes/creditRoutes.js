const router = require('express').Router();
const controller = require('../controllers/creditController');
const { protect, access } = require('../middleware/authMiddleware');
router.use(protect, access('credit'));
router.get('/', controller.getCredits);
router.post('/:id/payments', controller.payCredit);
module.exports = router;
