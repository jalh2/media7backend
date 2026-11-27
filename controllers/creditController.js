const Credit = require('../models/Credit');
const Transaction = require('../models/Transaction');
const { scope, activeShop, rate, once, audit } = require('../utils/operations');
const { list, id, number, money, fail } = require('../utils/validation');
const { tender } = require('../utils/payments');
const getCredits = async (req, res) => {
  const filter = scope(req, req.query.store, false);
  if (req.query.status) {
    if (!['pending', 'paid'].includes(req.query.status)) fail(400, 'Invalid status');
    filter.status = req.query.status;
  }
  res.json(await list(Credit, filter, req.query));
};
const payCredit = async (req, res) => {
  const creditId = id(req.params.id);
  const amountUSD = money(number(req.body.amountUSD, 'amountUSD', 0.01));
  const result = await once(Transaction, req, async (session, key) => {
    const credit = await Credit.findById(creditId).session(session);
    if (!credit) fail(404, 'Credit not found');
    scope(req, String(credit.store));
    await activeShop(credit.store, session);
    if (amountUSD > credit.balanceUSD) fail(409, 'Payment exceeds outstanding credit balance');
    const exchangeRate = await rate(session);
    const payment = tender(req.body, amountUSD, exchangeRate);
    const transaction = new Transaction({ ...key, type: 'credit_payment', store: credit.store, credit: credit._id, originalTransaction: credit.transactionId, totalUSD: amountUSD, totalLRD: money(amountUSD * exchangeRate), exchangeRate, ...payment });
    await transaction.save({ session });
    credit.paidUSD = money(credit.paidUSD + amountUSD);
    credit.balanceUSD = money(credit.balanceUSD - amountUSD);
    credit.status = credit.balanceUSD === 0 ? 'paid' : 'pending';
    await credit.save({ session });
    await audit(req, session, 'credit.payment', 'Transaction', transaction, { amountUSD, balanceUSD: credit.balanceUSD });
    return transaction;
  });
  res.status(201).json(result);
};
module.exports = { getCredits, payCredit };
