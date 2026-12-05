const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calculateSale, refundLine, money } = require('../utils/saleMath');
const { verifyOfflineReceipt } = require('../utils/payments');
const shop = { dualCurrency: true, allowDiscounts: true };
const line = { product: '000000000000000000000001', productName: 'Paper', itemID: 'P', quantity: 1, priceAtSaleUSD: 10, priceAtSaleLRD: 2000, unitCostUSD: 4, unitCostLRD: 900 };
const sale = body => calculateSale(shop, [line], body, 190);
test('LRD-only sales use independent selling prices and costs; mixed sales use configured rate', () => {
  const lrd = sale({ currency: 'LRD', amountReceivedLRD: 2000 });
  assert.equal(lrd.totalLRD, 2000);
  assert.equal(lrd.totalUSD, 10.53);
  assert.equal(lrd.profitLRD, 1100);
  assert.equal(lrd.profitUSD, 5.79);
  assert.equal(lrd.changeLRD, 0);
  const mixed = sale({ currency: 'BOTH', amountReceivedUSD: 5, amountReceivedLRD: 950 });
  assert.equal(mixed.totalUSD, 10);
  assert.equal(mixed.totalLRD, 1900);
  assert.equal(mixed.profitUSD, 6);
  assert.equal(mixed.changeUSD, 0);
  assert.equal(mixed.pricingCurrency, 'USD');
});
test('split change uses the selected USD portion and computes remaining LRD', () => {
  const mixed = sale({ currency: 'BOTH', amountReceivedUSD: 10, amountReceivedLRD: 950, changeCurrency: 'BOTH', changeUSD: 2 });
  assert.equal(mixed.changeUSD, 2);
  assert.equal(mixed.changeLRD, 570);
  assert.equal(mixed.changeCurrency, 'BOTH');
  assert.throws(() => sale({ currency: 'USD', amountReceivedUSD: 11, changeCurrency: 'BOTH', changeUSD: 2 }), /exceeds/);
  assert.throws(() => sale({ currency: 'USD', amountReceivedUSD: 15, changeCurrency: 'BOTH', changeUSD: 2, changeLRD: 999 }), /does not match/);
  const native = sale({ currency: 'LRD', amountReceivedLRD: 2500, changeCurrency: 'BOTH', changeUSD: 1 });
  assert.equal(native.changeUSD, 1);
  assert.equal(native.changeLRD, 310);
});
test('USD-only stores reject LRD tender, LRD pricing and LRD or mixed change', () => {
  for (const body of [{ currency: 'LRD', amountReceivedLRD: 3000 }, { currency: 'BOTH', amountReceivedUSD: 10 }, { amountReceivedUSD: 10, changeCurrency: 'LRD' }, { amountReceivedUSD: 10, changeCurrency: 'BOTH' }, { amountReceivedUSD: 10, amountReceivedLRD: 1 }]) assert.throws(() => calculateSale({}, [line], body, 190), /USD only/);
  assert.equal(calculateSale({}, [line], { amountReceivedUSD: 10 }, 190).dualCurrency, false);
});
test('zero LRD price is intentional and missing LRD values convert without overwriting inventory', () => {
  const zero = calculateSale(shop, [{ ...line, priceAtSaleLRD: 0 }], { currency: 'LRD' }, 190);
  assert.equal(zero.totalLRD, 0);
  const converted = calculateSale(shop, [{ ...line, priceAtSaleLRD: undefined, unitCostLRD: undefined }], { currency: 'LRD', amountReceivedLRD: 1900 }, 190);
  assert.equal(converted.totalLRD, 1900);
  assert.equal(converted.productsSold[0].unitCostLRD, 760);
  assert.equal(line.priceAtSaleLRD, 2000);
});
test('LRD underpayment cannot be hidden by USD rounding', () => {
  assert.throws(() => sale({ currency: 'LRD', amountReceivedLRD: 1999.99 }), /Insufficient/);
  assert.throws(() => sale({ currency: 'BOTH', amountReceivedUSD: 9.99, amountReceivedLRD: 1 }), /Insufficient/);
  assert.throws(() => calculateSale(shop, [line], { currency: 'BOTH', amountReceivedUSD: 0.01 }, 0.000001), /Insufficient/);
});
test('native totals, discount allocations and partial refunds conserve both currencies', () => {
  const result = calculateSale(shop, [{ ...line, quantity: 3, priceAtSaleLRD: 2000.01 }, { ...line, product: '000000000000000000000002', quantity: 2 }], { currency: 'LRD', amountReceivedLRD: 20000, discountPercent: 13, deliveryFeeUSD: 2 }, 193);
  assert.equal(money(result.productsSold.reduce((sum, item) => sum + item.netLineUSD, 0) + result.deliveryFeeUSD), result.totalUSD);
  assert.equal(money(result.productsSold.reduce((sum, item) => sum + item.netLineLRD, 0) + result.deliveryFeeLRD), result.totalLRD);
  for (const item of result.productsSold) {
    const refunds = Array.from({ length: item.quantity }, (_, returned) => refundLine(item, 1, 193, returned));
    assert.equal(money(refunds.reduce((sum, row) => sum + row.netLineUSD, 0)), item.netLineUSD);
    assert.equal(money(refunds.reduce((sum, row) => sum + row.netLineLRD, 0)), item.netLineLRD);
    assert.equal(money(refunds.reduce((sum, row) => sum + row.costLineUSD, 0)), item.costLineUSD);
    assert.equal(money(refunds.reduce((sum, row) => sum + row.costLineLRD, 0)), item.costLineLRD);
  }
});
test('legacy returns retain USD-based refunds rather than adding a new native refund', () => {
  const legacy = { ...line, quantity: 3, returnedQuantity: 2, netLineUSD: 0.01, unitCostUSD: 0, unitCostLRD: undefined };
  const refunded = refundLine(legacy, 1, 200);
  assert.equal(refunded.netLineUSD, 0);
  assert.equal(refunded.netLineLRD, 0);
});
test('offline reconciliation rejects changed currency policy, costs, LRD totals and change', () => {
  const calculated = { store: 'shop', ...sale({ currency: 'BOTH', amountReceivedUSD: 15, changeCurrency: 'BOTH', changeUSD: 2 }) };
  const receipt = { version: 1, ...calculated };
  verifyOfflineReceipt(receipt, calculated);
  for (const field of ['dualCurrency', 'pricingCurrency', 'changeLRD', 'profitLRD', 'totalLRD']) assert.throws(() => verifyOfflineReceipt({ ...receipt, [field]: null }, calculated), /conflict/);
  assert.throws(() => verifyOfflineReceipt({ ...receipt, productsSold: [{ ...receipt.productsSold[0], unitCostLRD: 1 }] }, calculated), /conflict/);
});
