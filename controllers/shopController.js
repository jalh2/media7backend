const Shop = require('../models/Shop');
const { atomic, audit } = require('../utils/operations');
const { text, fail, pick, id, list } = require('../utils/validation');
const fields = body => {
  const data = pick(body, ['name', 'type', 'allowDiscounts', 'active']);
  if (data.name !== undefined) { data.name = text(data.name, 'name'); data.nameKey = data.name.toLowerCase(); }
  for (const field of ['allowDiscounts', 'active']) if (data[field] !== undefined && typeof data[field] !== 'boolean') fail(400, `${field} must be boolean`);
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
module.exports = { createShop, updateShop, getShops };
