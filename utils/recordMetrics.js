const recordMetrics = [
  ['stockSelling', 'Stock value (selling)', 'At current selling prices'],
  ['stockCost', 'Stock value (cost)', 'At current unit costs'],
  ['sales', 'Sales', 'Recorded sales'],
  ['netSales', 'Net sales', 'Sales minus returned refunds'],
  ['profit', 'Profit', 'Margins after returns, incl. delivery fees'],
  ['netProfit', 'Net profit', 'Profit minus recorded expenses'],
  ['returns', 'Returns', 'Refunds at original prices'],
  ['expenses', 'Expenses', 'Recorded business spending'],
  ['stockUnits', 'Units in stock', 'Across this location'],
  ['lowStock', 'Low-stock products', 'At or below restock level']
];
const metricKeys = recordMetrics.map(([key]) => key);
const overviewAccess = user => user?.role === 'admin' || user?.accessibleModules?.some(key => ['records', 'records:summary'].includes(key));
const metricAccess = (user, key) => Boolean(overviewAccess(user) && metricKeys.includes(key) && (user.role === 'admin' || user.recordMetrics?.includes(key)));
const selectSummary = (user, data) => {
  const inventory = data.inventory || {}, transactions = data.transactions || [], expenses = data.expenses || {};
  const sale = transactions.find(row => row._id === 'sale') || {}, returned = transactions.find(row => row._id === 'return') || {};
  const round = value => Math.round((value + Number.EPSILON) * 100) / 100;
  const profit = field => round(transactions.reduce((sum, row) => sum + (row[field] || 0), 0));
  const amount = (usd, lrd) => ({ usd: usd ?? 0, lrd: lrd ?? 0 });
  const values = {
    stockSelling: { usd: inventory.valueUSD ?? 0, lrd: inventory.valueLRD, products: inventory.products || 0 },
    stockCost: { usd: inventory.costValueUSD, lrd: inventory.costValueLRD },
    sales: { ...amount(sale.totalUSD, sale.totalLRD), count: sale.count || 0 },
    netSales: amount(round((sale.totalUSD || 0) - (returned.totalUSD || 0)), round((sale.totalLRD || 0) - (returned.totalLRD || 0))),
    profit: amount(profit('profitUSD'), profit('profitLRD')),
    netProfit: amount(round(profit('profitUSD') - (expenses.totalUSD || 0)), round(profit('profitLRD') - (expenses.totalLRD || 0))),
    returns: amount(returned.totalUSD, returned.totalLRD),
    expenses: amount(expenses.totalUSD, expenses.totalLRD),
    stockUnits: { value: inventory.quantity || 0 },
    lowStock: { value: inventory.lowStock || 0 }
  };
  return { ...(user?.role === 'admin' ? data : {}), metrics: Object.fromEntries(metricKeys.filter(key => metricAccess(user, key)).map(key => [key, values[key]])) };
};
module.exports = { recordMetrics, metricKeys, metricAccess, overviewAccess, selectSummary };
