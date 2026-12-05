const router = require('express').Router();
const controller = require('../controllers/recordsController');
const { protect, admin, recordsAccess } = require('../middleware/authMiddleware');
router.use(protect);
router.get('/movements', recordsAccess('movements'), controller.getMovements);
router.get('/summary', recordsAccess('summary'), controller.getSummary);
router.get('/audit', recordsAccess('audit'), controller.getAudit);
router.post('/recalculate-profit', admin, controller.recalculateProfit);
module.exports = router;
