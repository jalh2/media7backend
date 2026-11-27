const router = require('express').Router();
const { protect, access } = require('../middleware/authMiddleware');
const controller = require('../controllers/transactionController');
router.use(protect, access('returns'));
router.post('/', controller.createReturn);
router.get('/', async (req, res) => {
  const { scope } = require('../utils/operations');
  const { list } = require('../utils/validation');
  res.json(await list(require('../models/Transaction'), { ...scope(req, req.query.store, false), type: 'return' }, req.query));
});
module.exports = router;
