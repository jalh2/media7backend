const mongoose = require('mongoose');
const Transaction = require('../models/Transaction');
const StockMovement = require('../models/StockMovement');
const AuditLog = require('../models/AuditLog');
const Product = require('../models/Product');
const Expense = require('../models/Expense');
const User = require('../models/User');
const Shop = require('../models/Shop');
const { scope, atomic } = require('../utils/operations');
const { list, dateRange, money } = require('../utils/validation');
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
      const objectIds = ids.filter(id => mongoose.isValidObjectId(id));
      if (!objectIds.length) return [];
      return (await Model.find({ _id: { $in: objectIds } }).lean()).map(doc => [String(doc._id), label(doc)]);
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
  const { metricKeys, metricAccess } = require('../utils/recordMetrics');
  if (!metricKeys.some(key => metricAccess(req.user, key))) return res.json({ metrics: {} });
  const aggregate = (Model, group, match = filter) => Model.aggregate([{ $match: match }, { $group: { _id: null, ...group } }]);
  const settings = await require('../models/Settings').findById('company').lean();
  const exchangeRate = settings?.usdToLRD || null;
  const lrdValue = (lrd, usd) => ({ $ifNull: [lrd, { $round: [{ $multiply: [usd, exchangeRate] }, 2] }] });
  const [inventory, transactions, expenses] = await Promise.all([
    aggregate(Product, { products: { $sum: 1 }, quantity: { $sum: '$quantityInStock' }, valueUSD: { $sum: { $multiply: ['$quantityInStock', '$sellingPriceUSD'] } }, costValueUSD: { $sum: { $multiply: ['$quantityInStock', { $ifNull: ['$unitCost', 0] }] } }, valueLRD: { $sum: { $multiply: ['$quantityInStock', lrdValue('$sellingPriceLRD', '$sellingPriceUSD')] } }, costValueLRD: { $sum: { $multiply: ['$quantityInStock', lrdValue('$unitCostLRD', { $ifNull: ['$unitCost', 0] })] } }, missingPriceLRD: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$sellingPriceLRD', null] }, null] }, 1, 0] } }, missingCostLRD: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$unitCostLRD', null] }, null] }, 1, 0] } }, lowStock: { $sum: { $cond: [{ $lte: ['$quantityInStock', '$restockLevel'] }, 1, 0] } } }, { ...filter, active: true }),
    Transaction.aggregate([{ $match: activity }, { $group: { _id: '$type', count: { $sum: 1 }, totalUSD: { $sum: '$totalUSD' }, totalLRD: { $sum: '$totalLRD' }, profitUSD: { $sum: { $ifNull: ['$profitUSD', 0] } }, profitLRD: { $sum: { $ifNull: ['$profitLRD', { $round: [{ $multiply: [{ $ifNull: ['$profitUSD', 0] }, '$exchangeRate'] }, 2] }] } } } }]),
    aggregate(Expense, { totalUSD: { $sum: '$amountUSD' }, totalLRD: { $sum: '$amountLRD' } }, activity)
  ]);
  const stock = inventory[0] || { products: 0, quantity: 0, valueUSD: 0, costValueUSD: 0, valueLRD: 0, costValueLRD: 0, lowStock: 0 };
  if (!exchangeRate && stock.missingPriceLRD) stock.valueLRD = null;
  if (!exchangeRate && stock.missingCostLRD) stock.costValueLRD = null;
  delete stock.missingPriceLRD; delete stock.missingCostLRD;
  res.json(require('../utils/recordMetrics').selectSummary(req.user, { inventory: stock, transactions, expenses: expenses[0] || {} }));
};
const recalculateProfit = async (req, res) => {
  const scoped = scope(req, req.body.store, false);
  const base = scoped.store ? { store: scoped.store } : {};
  const result = await atomic(async session => {
    const costs = new Map();
    const productCost = async product => {
      const key = String(product);
      if (!costs.has(key)) costs.set(key, (await Product.findById(product).session(session).select('unitCost'))?.unitCost || 0);
      return costs.get(key);
    };
    const fixLineCost = async line => {
      if (line.external || !line.product || line.unitCostUSD || line.unitCostLRD !== undefined) return false;
      const cost = await productCost(line.product);
      if (!cost) return false;
      line.unitCostUSD = cost;
      return true;
    };
    const lineNet = line => line.netLineUSD ?? money((line.priceAtSaleUSD || 0) * line.quantity);
    const margin = line => money(lineNet(line) - (line.costLineUSD ?? money((line.unitCostUSD || 0) * line.quantity)));
    let scanned = 0;
    let updated = 0;
    for await (const transaction of Transaction.find({ ...base, type: 'sale' }).session(session).cursor()) {
      scanned += 1;
      let changed = false;
      for (const line of transaction.productsSold) if (await fixLineCost(line)) changed = true;
      const profitUSD = money((transaction.deliveryFeeUSD || 0) + transaction.productsSold.reduce((sum, line) => sum + margin(line), 0));
      if (profitUSD !== transaction.profitUSD) { transaction.profitUSD = profitUSD; changed = true; }
      if (changed) { await transaction.save({ session }); updated += 1; }
    }
    const returnsByOriginal = new Map();
    for await (const transaction of Transaction.find({ ...base, type: 'return' }).session(session).cursor()) {
      scanned += 1;
      let changed = false;
      const original = transaction.originalTransaction ? await Transaction.findById(transaction.originalTransaction).session(session) : null;
      if (original && !transaction.currencyVersion) {
        let totalUSD = 0;
        for (const line of transaction.productsSold) {
          const source = original.productsSold.find(item => String(item.product) === String(line.product));
          if (!source || !source.quantity) continue;
          if (source.unitCostUSD && !line.unitCostUSD) { line.unitCostUSD = source.unitCostUSD; changed = true; }
          const refund = money(lineNet(source) * line.quantity / source.quantity);
          totalUSD = money(totalUSD + refund);
          if (refund !== line.netLineUSD) { line.netLineUSD = refund; changed = true; }
          const unit = refund / line.quantity;
          if (unit !== line.netUnitUSD) { line.netUnitUSD = unit; changed = true; }
        }
        if (totalUSD !== transaction.totalUSD) { transaction.totalUSD = totalUSD; changed = true; }
        if (totalUSD !== transaction.refundUSD) { transaction.refundUSD = totalUSD; changed = true; }
        const totalLRD = money(totalUSD * transaction.exchangeRate);
        if (totalLRD !== transaction.totalLRD) { transaction.totalLRD = totalLRD; changed = true; }
      }
      if (original) {
        const key = String(original._id);
        returnsByOriginal.set(key, [...(returnsByOriginal.get(key) || []), transaction]);
      }
      for (const line of transaction.productsSold) if (await fixLineCost(line)) changed = true;
      const profitUSD = -money(transaction.totalUSD - transaction.productsSold.reduce((sum, line) => sum + (line.costLineUSD ?? money((line.unitCostUSD || 0) * line.quantity)), 0));
      if (profitUSD !== transaction.profitUSD) { transaction.profitUSD = profitUSD; changed = true; }
      if (changed) { await transaction.save({ session }); updated += 1; }
    }
    for (const [originalId, returns] of returnsByOriginal) {
      const original = await Transaction.findById(originalId).session(session);
      if (!original) continue;
      scanned += 1;
      const returnedUSD = money(returns.reduce((sum, item) => sum + item.totalUSD, 0));
      let changed = returnedUSD !== (original.returnedUSD || 0);
      if (changed) original.returnedUSD = returnedUSD;
      for (const line of original.productsSold) {
        const quantity = returns.reduce((sum, item) => sum + (item.productsSold.find(line2 => String(line2.product) === String(line.product))?.quantity || 0), 0);
        if (quantity !== (line.returnedQuantity || 0)) { line.returnedQuantity = quantity; changed = true; }
      }
      if (changed) { await original.save({ session }); updated += 1; }
    }
    await AuditLog.create([{ actor: req.user._id, action: 'records.recalculateProfit', entity: 'Transaction', entityId: 'profit-recalculation', store: scoped.store || undefined, details: { scanned, updated } }], { session });
    return { scanned, updated };
  });
  res.json(result);
};
module.exports = { getMovements, getAudit, getSummary, recalculateProfit };
