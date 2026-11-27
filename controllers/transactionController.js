const Product = require('../models/Product');
const Transaction = require('../models/Transaction');
const Credit = require('../models/Credit');
const StockMovement = require('../models/StockMovement');
const { scope, activeShop, rate, once, audit } = require('../utils/operations');
const { fail, number, text, optionalText, id, money, list } = require('../utils/validation');
const { tender, cart, verifyOfflineReceipt } = require('../utils/payments');

const createSale = async (req, res) => {
  const store = scope(req, req.body.store).store;
  const items = cart(req.body);
  if (req.body.currency === 'CREDIT' && req.user.role !== 'admin' && !req.user.accessibleModules.includes('credit')) fail(403, 'Credit module access required');
  const result = await once(Transaction, req, async (session, key) => {
    const shop = await activeShop(store, session);
    const exchangeRate = await rate(session);
    const productsSold = [];
    for (const item of items) {
      const product = await Product.findOne({ _id: item.product, store, active: true }).session(session);
      if (!product) fail(404, 'Product not found in this shop');
      if (product.quantityInStock < item.quantity) fail(409, `Insufficient stock for ${product.productName}`);
      productsSold.push({ product: product._id, productName: product.productName, itemID: product.itemID, quantity: item.quantity, priceAtSaleUSD: product.sellingPriceUSD });
    }
    const subtotalUSD = number(money(productsSold.reduce((sum, item) => sum + money(item.priceAtSaleUSD * item.quantity), 0)), 'subtotalUSD');
    let discountUSD = number(req.body.discountUSD ?? 0, 'discountUSD');
    if (req.body.discountPercent !== undefined) {
      if (discountUSD) fail(400, 'Use only one discount type');
      const percent = number(req.body.discountPercent, 'discountPercent');
      if (percent > 100) fail(400, 'Discount cannot exceed 100%');
      discountUSD = money(subtotalUSD * percent / 100);
    }
    discountUSD = money(discountUSD);
    if (discountUSD && !shop.allowDiscounts) fail(403, 'Discounts are disabled for this shop');
    if (discountUSD > subtotalUSD) fail(400, 'Discount exceeds subtotal');
    const totalUSD = money(subtotalUSD - discountUSD);
    if (req.body.offlineReceipt !== undefined && (req.body.offlineReceipt?.exchangeRate !== exchangeRate || req.body.offlineReceipt?.totalUSD !== totalUSD)) fail(409, 'Offline receipt conflict: prices or exchange rate changed; review required');
    let allocated = 0;
    let cumulativeGross = 0;
    productsSold.forEach(item => {
      cumulativeGross = money(cumulativeGross + money(item.priceAtSaleUSD * item.quantity));
      const cumulativeNet = subtotalUSD ? money(cumulativeGross / subtotalUSD * totalUSD) : 0;
      item.netLineUSD = money(cumulativeNet - allocated);
      item.netUnitUSD = item.netLineUSD / item.quantity;
      allocated = cumulativeNet;
    });
    const creditSale = req.body.currency === 'CREDIT';
    const customerName = creditSale ? text(req.body.customerName, 'customerName') : (req.body.customerName ? text(req.body.customerName, 'customerName') : undefined);
    if (creditSale && totalUSD <= 0) fail(400, 'Credit sale must have a positive total');
    const payment = creditSale ? { currency: 'CREDIT', paymentMethod: 'Credit' } : tender(req.body, totalUSD, exchangeRate);
    const calculated = { store, productsSold, subtotalUSD, discountUSD, totalUSD, totalLRD: money(totalUSD * exchangeRate), exchangeRate, amountReceivedUSD: 0, amountReceivedLRD: 0, change: 0, changeCurrency: 'USD', ...payment };
    if (req.body.offlineReceipt !== undefined) verifyOfflineReceipt(req.body.offlineReceipt, calculated);
    const transaction = new Transaction({ ...key, type: 'sale', ...calculated, customerName });
    if (creditSale) {
      const credit = new Credit({ store, transactionId: transaction._id, customerName, customerPhone: optionalText(req.body.customerPhone, 'customerPhone'), totalUSD, balanceUSD: totalUSD });
      await credit.save({ session });
      transaction.credit = credit._id;
    }
    await transaction.save({ session });
    for (const item of items) {
      const product = await Product.findOne({ _id: item.product, store }).session(session);
      const before = product.quantityInStock;
      product.quantityInStock -= item.quantity;
      await product.save({ session });
      await StockMovement.create([{ type: 'sale', store, product: product._id, actor: req.user._id, quantity: -item.quantity, before, after: product.quantityInStock, transaction: transaction._id, reason: 'Cashier sale' }], { session });
    }
    await audit(req, session, 'sale.create', 'Transaction', transaction, { totalUSD, discountUSD, currency: transaction.currency });
    return transaction;
  });
  res.status(201).json(result);
};
const createReturn = async (req, res) => {
  const originalId = id(req.body.originalTransaction, 'originalTransaction');
  const items = cart(req.body);
  const reason = optionalText(req.body.reason, 'reason');
  const result = await once(Transaction, req, async (session, key) => {
    const original = await Transaction.findOne({ _id: originalId, type: 'sale' }).session(session);
    if (!original) fail(404, 'Original sale not found');
    scope(req, String(original.store));
    await activeShop(original.store, session);
    const productsSold = [];
    let totalUSD = 0;
    for (const item of items) {
      const line = original.productsSold.find(line => String(line.product) === item.product);
      if (!line || line.returnedQuantity + item.quantity > line.quantity) fail(409, 'Return exceeds remaining sold quantity');
      const refund = money(money(line.netLineUSD * (line.returnedQuantity + item.quantity) / line.quantity) - money(line.netLineUSD * line.returnedQuantity / line.quantity));
      totalUSD = money(totalUSD + refund);
      line.returnedQuantity += item.quantity;
      productsSold.push({ product: line.product, itemID: line.itemID, productName: line.productName, quantity: item.quantity, priceAtSaleUSD: line.priceAtSaleUSD, netUnitUSD: refund / item.quantity, netLineUSD: refund });
    }
    let creditAdjustmentUSD = 0;
    if (original.credit) {
      const credit = await Credit.findById(original.credit).session(session);
      if (!credit) fail(409, 'Credit account is missing');
      creditAdjustmentUSD = Math.min(totalUSD, credit.balanceUSD);
      credit.returnedUSD = money(credit.returnedUSD + totalUSD);
      credit.balanceUSD = money(credit.balanceUSD - creditAdjustmentUSD);
      credit.status = credit.balanceUSD === 0 ? 'paid' : 'pending';
      await credit.save({ session });
    }
    const currency = req.body.currency || 'USD';
    if (!['USD', 'LRD'].includes(currency)) fail(400, 'Refund currency must be USD or LRD');
    const transaction = new Transaction({ ...key, type: 'return', store: original.store, originalTransaction: original._id, productsSold, totalUSD, totalLRD: money(totalUSD * original.exchangeRate), exchangeRate: original.exchangeRate, currency, returnReason: reason, credit: original.credit, creditAdjustmentUSD, refundUSD: money(totalUSD - creditAdjustmentUSD) });
    await transaction.save({ session });
    original.returnedUSD = money(original.returnedUSD + totalUSD);
    await original.save({ session });
    for (const item of items) {
      const product = await Product.findById(item.product).session(session);
      if (!product) fail(409, 'Original inventory item is missing');
      const before = product.quantityInStock;
      product.quantityInStock += item.quantity;
      await product.save({ session });
      await StockMovement.create([{ type: 'return', store: product.store, product: product._id, actor: req.user._id, quantity: item.quantity, before, after: product.quantityInStock, transaction: transaction._id, reason }], { session });
    }
    await audit(req, session, 'return.create', 'Transaction', transaction, { totalUSD, creditAdjustmentUSD, reason });
    return transaction;
  });
  res.status(201).json(result);
};
const getTransactions = async (req, res) => {
  const filter = scope(req, req.query.store, false);
  if (req.query.type) {
    if (!['sale', 'return', 'credit_payment'].includes(req.query.type)) fail(400, 'Invalid transaction type');
    filter.type = req.query.type;
  }
  res.json(await list(Transaction, filter, req.query));
};
const getTransaction = async (req, res) => {
  const input = text(req.params.id, 'transaction reference', 104);
  const offline = /^OFF-/i.test(input);
  const reference = offline ? input.slice(4) : input;
  const canonical = /^[a-f\d]{24}$/i.test(reference);
  if (!offline && !canonical && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(reference)) id(reference);
  let transaction = !offline && canonical ? await Transaction.findById(reference) : null;
  if (!transaction) {
    let matches = await Transaction.find({ ...scope(req, undefined, false), offlineReference: reference }).limit(2);
    if (!matches.length) matches = await Transaction.find({ ...scope(req, undefined, false), idempotencyKey: reference }).limit(2);
    if (matches.length > 1) fail(409, 'Receipt reference is ambiguous; use the server transaction ID');
    transaction = matches[0];
  }
  if (!transaction) fail(404, 'Transaction not found');
  scope(req, String(transaction.store));
  res.json(transaction);
};
const createOfflineSale = async (req, res) => {
  if (!req.body.offlineReceipt || req.body.offlineReceipt.version !== 1) fail(400, 'A version 1 offline receipt is required');
  return createSale(req, res);
};
module.exports = { createSale, createOfflineSale, createReturn, getTransactions, getTransaction };
