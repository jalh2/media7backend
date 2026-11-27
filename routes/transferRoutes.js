const router = require('express').Router();
const { protect, access } = require('../middleware/authMiddleware');
router.use(protect, access('transfers'));
router.post('/', require('../controllers/productController').transferStock);
router.get('/', require('../controllers/recordsController').getMovements);
module.exports = router;
