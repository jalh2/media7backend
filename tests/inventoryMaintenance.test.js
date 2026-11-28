const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { parseRows, commit } = require('../controllers/inventoryImportController');
const { resetDatabase } = require('../reset_database');
const User = require('../models/User');
const Shop = require('../models/Shop');
const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
test('spreadsheet mapping ignores numbering, amounts and total rows and rejects invalid quantities', () => {
  const rows = [['RANG', 'MODELS', 'QTY', 'U PRICE', 'AMOUNTS'], [1, 'Light', 5, 207.7, 999], [null, null, 'TOTAL', null, 999]];
  assert.deepEqual(parseRows(rows), [{ productName: 'Light', quantityInStock: 5, unitCost: 207.7, sellingPriceUSD: 0 }]);
  rows[1][2] = 1.5;
  assert.throws(() => parseRows(rows), /QTY/);
  assert.throws(() => parseRows([['Wrong']]), /headers/);
});
test('imports replay without duplicate stock; maintenance reset preserves admins and revokes sessions', async () => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '7.0.14' } });
  try {
    await mongoose.connect(replica.getUri());
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const admin = await User.create({ username: 'admin', password: 'password', role: 'admin' });
    await User.create({ username: 'second', password: 'password', role: 'admin' });
    await User.create({ username: 'cashier', password: 'password' });
    const shop = await Shop.create({ name: 'Shop', nameKey: 'shop' });
    const req = { user: admin, originalUrl: '/api/products/import', get: () => 'import-key', body: { store: String(shop._id), items: [{ productName: 'Light', quantityInStock: 5, unitCost: 207.7 }] } };
    const res = { status() { return this; }, json(value) { this.result = value; } };
    await commit(req, res);
    await commit(req, res);
    assert.equal(await Product.countDocuments(), 1);
    assert.equal(await StockMovement.countDocuments(), 1);
    assert.equal((await Product.findOne()).sellingPriceUSD, 0);
    req.body.items[0].quantityInStock = 6;
    await assert.rejects(commit(req, res), /different request/);
    await assert.rejects(resetDatabase('admin', 'password', 'wrong'), /Confirmation/);
    await assert.rejects(resetDatabase('cashier', 'password', 'WIPE ALL DATA EXCEPT ADMINS'), /credentials/);
    assert.equal(await Product.countDocuments(), 1);
    await resetDatabase('admin', 'password', 'WIPE ALL DATA EXCEPT ADMINS');
    assert.equal(await User.countDocuments(), 2);
    assert.equal(await Product.countDocuments(), 0);
    assert.equal(await Shop.countDocuments(), 0);
    assert.equal((await User.findById(admin._id).select('+tokenVersion')).tokenVersion, 1);
  } finally { await mongoose.disconnect(); await replica.stop(); }
});
