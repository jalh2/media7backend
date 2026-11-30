const mongoose = require('mongoose');
const Transaction = require('../models/Transaction');
const StockMovement = require('../models/StockMovement');
const AuditLog = require('../models/AuditLog');
const Product = require('../models/Product');
const Expense = require('../models/Expense');
const Credit = require('../models/Credit');
const User = require('../models/User');
const Shop = require('../models/Shop');
const { scope } = require('../utils/operations');
const { list, dateRange } = require('../utils/validation');
const getMovements = async (req, res) => {
  const filter = scope(req, req.query.store, false);
  const visible = filter.store ? { $or: [{ store: filter.store }, { destinationStore: filter.store }] } : {};
  if (req.baseUrl === '/api/transfers') visible.type = 'transfer';
  const result = await list(StockMovement, visible, req.query);
  const products = await Product.find({ _id: { $in: result.items.map(item => item.product) } }).select('productName itemID').lean();
  const names = new Map(products.map(product => [String(product._id), product]));
  result.items = result.items.map(item => ({ ...item, productName: names.get(String(item.product))?.productName || null, productItemID: names.get(String(item.product))?.itemID || null }));
  res.json(result);
};
const entityLabels = {
  Product: [Product, doc => doc.productName],
  Shop: [Shop, doc => doc.name],
  User: [User, doc => doc.username],
  Transaction: [Transaction, doc => `${doc.type} transaction`],
  Expense: [Expense, doc => doc.category || 'Expense'],
  StockMovement: [StockMovement, doc => `${doc.type} movement`],
  Settings: [null, () => 'Company settings'],
};
const getAudit = async (req, res) => {
  const result = await list(AuditLog, {}, req.query);
  const groups = {};
  for (const item of result.items) (groups[item.entity] ||= []).push(item.entityId);
  const [actors, ...resolved] = await Promise.all([
    User.find({ _id: { $in: result.items.map(item => item.actor) } }).select('username').lean(),
    ...Object.entries(groups).map(async ([entity, ids]) => {
      const resolver = entityLabels[entity];
      if (!resolver) return [];
      const [Model, label] = resolver;
      if (!Model) return ids.map(entityId => [entityId, label()]);
      return (await Model.find({ _id: { $in: ids } }).lean()).map(doc => [String(doc._id), label(doc)]);
    }),
  ]);
  const actorNames = new Map(actors.map(user => [String(user._id), user.username]));
  const entityNames = new Map(resolved.flat());
  result.items = result.items.map(item => ({ ...item, actorName: actorNames.get(String(item.actor)) || 'Deleted user', entityName: entityNames.get(item.entityId) || `#${item.entityId.slice(-6)}` }));
  res.json(result);
};
const getSummary = async (req, res) => {
  const scoped = scope(req, req.query.store, false);
  const filter = scoped.store ? { store: typeof scoped.store === 'string' ? new mongoose.Types.ObjectId(scoped.store) : scoped.store } : {};
  const activity = { ...filter, ...dateRange(req.query) };
  const aggregate = (Model, group, match = filter) => Model.aggregate([{ $match: match }, { $group: { _id: null, ...group } }]);
  const [inventory, transactions, expenses, credits] = await Promise.all([
    aggregate(Product, { products: { $sum: 1 }, quantity: { $sum: '$quantityInStock' }, valueUSD: { $sum: { $multiply: ['$quantityInStock', '$sellingPriceUSD'] } }, costValueUSD: { $sum: { $multiply: ['$quantityInStock', { $ifNull: ['$unitCost', 0] }] } }, lowStock: { $sum: { $cond: [{ $lte: ['$quantityInStock', '$restockLevel'] }, 1, 0] } } }, { ...filter, active: true }),
    Transaction.aggregate([{ $match: activity }, { $group: { _id: '$type', count: { $sum: 1 }, totalUSD: { $sum: '$totalUSD' } } }]),
    aggregate(Expense, { totalUSD: { $sum: '$amountUSD' } }, activity),
    aggregate(Credit, { outstandingUSD: { $sum: '$balanceUSD' } })
  ]);
  res.json({ inventory: inventory[0] || { products: 0, quantity: 0, valueUSD: 0, costValueUSD: 0, lowStock: 0 }, transactions, expenses: expenses[0] || {}, credits: credits[0] || {} });
};
module.exports = { getMovements, getAudit, getSummary };
