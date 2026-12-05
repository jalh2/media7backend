const Shop = require('../models/Shop');
const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
const Transaction = require('../models/Transaction');
const Expense = require('../models/Expense');
const InventoryImport = require('../models/InventoryImport');
const User = require('../models/User');
const { atomic, audit } = require('../utils/operations');
const { text, fail, pick, id, list } = require('../utils/validation');
const fields = body => {
  const data = pick(body, ['name', 'type', 'allowDiscounts', 'dualCurrency', 'active']);
  if (data.name !== undefined) { data.name = text(data.name, 'name'); data.nameKey = data.name.toLowerCase(); }
  for (const field of ['allowDiscounts', 'dualCurrency', 'active']) if (data[field] !== undefined && typeof data[field] !== 'boolean') fail(400, `${field} must be boolean`);
  return data;
};
const createShop = async (req, res) => {
  const data = fields(req.body);
  const shop = await atomic(async session => {
    const shop = new Shop(data);
    await shop.save({ session });
    await audit(req, session, 'shop.create', 'Shop', shop, data);
    return shop;
  });
  res.status(201).json(shop);
};
const updateShop = async (req, res) => {
  const data = fields(req.body);
  const shop = await atomic(async session => {
    const shop = await Shop.findByIdAndUpdate(id(req.params.id), { $set: data, $inc: { operationVersion: 1 } }, { new: true, runValidators: true, session });
    if (!shop) fail(404, 'Shop not found');
    await audit(req, session, 'shop.update', 'Shop', shop, data);
    return shop;
  });
  res.json(shop);
};
const getShops = async (req, res) => res.json(await list(Shop, req.user.role === 'admin' ? {} : { _id: { $in: req.user.shops }, active: true }, req.query));
const deleteShop = async (req, res) => {
  const shopId = id(req.params.id);
  const result = await atomic(async session => {
    const shop = await Shop.findById(shopId).session(session);
    if (!shop) fail(404, 'Shop not found');
    if (shop.active) fail(409, 'Archive the shop before deleting it');
    await Product.deleteMany({ store: shopId }, { session });
    await StockMovement.deleteMany({ $or: [{ store: shopId }, { destinationStore: shopId }] }, { session });
    await Transaction.deleteMany({ store: shopId }, { session });
    await Expense.deleteMany({ store: shopId }, { session });
    await InventoryImport.deleteMany({ store: shopId }, { session });
    await User.updateMany({ shops: shopId }, { $pull: { shops: shopId } }, { session });
    await Shop.deleteOne({ _id: shopId }, { session });
    await audit(req, session, 'shop.delete', 'Shop', shop, { name: shop.name });
    return { deleted: true };
  });
  res.json(result);
};
module.exports = { createShop, updateShop, getShops, deleteShop };
