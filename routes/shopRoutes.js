const router = require('express').Router();
const controller = require('../controllers/shopController');
const { protect, admin } = require('../middleware/authMiddleware');
router.use(protect);
router.get('/', controller.getShops);
router.post('/', admin, controller.createShop);
router.patch('/:id', admin, controller.updateShop);
module.exports = router;
