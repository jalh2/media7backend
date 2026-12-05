const { test } = require('node:test');
const assert = require('node:assert/strict');
const { number, id, page, escapeRegex } = require('../utils/validation');
const { tender, cart } = require('../utils/payments');
const { scope } = require('../utils/operations');
const { image } = require('../middleware/upload');
test('shops default to USD-only and persist an explicit dual-currency choice', async () => {
  const Shop = require('../models/Shop');
  const legacy = new Shop({ name: 'Legacy', nameKey: 'legacy' });
  assert.equal(legacy.dualCurrency, false);
  await legacy.validate();
  const dual = new Shop({ name: 'Dual', nameKey: 'dual', dualCurrency: true });
  await dual.validate();
  assert.equal(dual.toObject().dualCurrency, true);
});
test('independent LRD product prices and costs are optional and bounded', async () => {
  const Product = require('../models/Product');
  const product = new Product({ productName: 'Paper', nameKey: 'paper', sellingPriceUSD: 10, unitCost: 4, store: '000000000000000000000001' });
  await product.validate();
  assert.equal(product.sellingPriceLRD, undefined);
  product.sellingPriceLRD = 2000;
  product.unitCostLRD = 900;
  await product.validate();
  assert.equal(product.toObject().sellingPriceLRD, 2000);
  assert.equal(product.unitCost, 4);
  product.unitCostLRD = -1;
  await assert.rejects(product.validate());
});
test('numeric and identifier validation rejects malformed input', () => {
  for (const value of [NaN, Infinity, -1, '', ' ', 'abc', true, [], {}, null]) assert.throws(() => number(value, 'value'));
  assert.equal(number('1', 'value'), 1);
  assert.equal(number(' 2.50 ', 'value'), 2.5);
  assert.throws(() => number(1.5, 'quantity', 0, true));
  for (const value of ['', {}, 'not-an-object-id']) assert.throws(() => id(value));
  for (const value of ['-1', '101', '1.1', 'NaN']) assert.throws(() => page({ limit: value }));
  assert.equal(escapeRegex('[item].*'), '\\[item\\]\\.\\*');
});
test('tender handles mixed currencies and rejects payment mismatches', () => {
  assert.equal(tender({ currency: 'BOTH', amountReceivedUSD: 5, amountReceivedLRD: 1200, changeCurrency: 'LRD' }, 10, 200).change, 200);
  assert.throws(() => tender({ currency: 'USD', amountReceivedLRD: 2000 }, 10, 200));
  assert.throws(() => tender({ amountReceivedUSD: 9 }, 10, 200));
  assert.throws(() => tender({ currency: 'CREDIT' }, 10, 200));
});
test('cart validation rejects duplicate, fractional, and empty entries', () => {
  const product = '000000000000000000000001';
  for (const items of [[], [null], [{ product, quantity: 0.5 }], [{ product, quantity: 1 }, { product, quantity: 1 }]]) assert.throws(() => cart({ items }));
  assert.deepEqual(cart({ items: [{ product, quantity: 2 }] }), [{ product, quantity: 2 }]);
});
test('shop scope cannot be supplied by an unauthorized cashier', () => {
  const store = '000000000000000000000001';
  const req = { user: { role: 'cashier', shops: [store] } };
  assert.deepEqual(scope(req, store), { store });
  assert.throws(() => scope(req, '000000000000000000000002'));
  assert.throws(() => scope(req));
});
test('base64 image validation rejects SVG, invalid bytes and oversized content', () => {
  assert.throws(() => image(null, 'data:image/svg+xml;base64,PHN2Zz4='));
  assert.throws(() => image(null, 'data:image/png;base64,YWJj'));
  const buffer = Buffer.alloc(2 * 1024 * 1024 + 1);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer);
  assert.throws(() => image({ buffer, mimetype: 'image/png' }));
  assert.equal(image(null, null), null);
});
test('JWT setup generates a secret without changing other settings or overwriting existing secrets', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'media7-jwt-'));
  const envPath = path.join(directory, '.env');
  const generate = require('../utils/generateJwtSecret');
  try {
    for (const source of ['PORT=5000\r\nJWT_SECRET=\r\nOTHER=unchanged\r\n', 'PORT=5000']) {
      fs.writeFileSync(envPath, source);
      assert.equal(generate(envPath), true);
      const saved = fs.readFileSync(envPath, 'utf8');
      const settings = require('dotenv').parse(saved);
      assert.ok(/^[a-f0-9]{96}$/.test(settings.JWT_SECRET));
      assert.equal(settings.PORT, '5000');
      if (source.includes('OTHER=')) assert.equal(settings.OTHER, 'unchanged');
      assert.equal(generate(envPath), false);
      assert.ok(fs.readFileSync(envPath, 'utf8') === saved);
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
