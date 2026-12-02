const router = require('express').Router();
const controller = require('../controllers/recordsController');
const { protect, access, admin } = require('../middleware/authMiddleware');
router.use(protect, access('records'));
router.get('/movements', controller.getMovements);
router.get('/summary', controller.getSummary);
router.get('/audit', admin, controller.getAudit);
router.post('/recalculate-profit', admin, controller.recalculateProfit);
module.exports = router;
