const Expense = require('../models/Expense');
const { scope, activeShop, rate, once, audit } = require('../utils/operations');
const { list, optionalText, number, money, fail } = require('../utils/validation');
const getExpenses = async (req, res) => res.json(await list(Expense, scope(req, req.query.store, false), req.query));
const createExpense = async (req, res) => {
  const store = scope(req, req.body.store).store;
  const category = optionalText(req.body.category, 'category');
  const amount = number(req.body.amount, 'amount', 0.01);
  const originalCurrency = req.body.currency || 'USD';
  if (!['USD', 'LRD'].includes(originalCurrency)) fail(400, 'Invalid currency');
  const description = optionalText(req.body.description, 'description');
  const expense = await once(Expense, req, async (session, key) => {
    const shop = await activeShop(store, session);
    if (!shop.dualCurrency && originalCurrency !== 'USD') fail(400, 'This store records expenses in USD only');
    const exchangeRate = await rate(session);
    const amountUSD = money(originalCurrency === 'USD' ? amount : amount / exchangeRate);
    const amountLRD = money(originalCurrency === 'LRD' ? amount : amount * exchangeRate);
    const [expense] = await Expense.create([{ ...key, store, category, description, originalCurrency, amountUSD, amountLRD, exchangeRate }], { session });
    await audit(req, session, 'expense.create', 'Expense', expense, { category, amountUSD });
    return expense;
  });
  res.status(201).json(expense);
};
module.exports = { getExpenses, createExpense };
