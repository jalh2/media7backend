const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'disposable-batch-transfer-test-secret-123456789';
const app = require('../app');
const User = require('../models/User');
const Product = require('../models/Product');

let replica, server, base, token, sourceShop, destShop, prodA, prodB;
const request = async (path, method = 'GET', body, key = 'batch-transfer-key') => {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'Idempotency-Key': key
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { status: response.status, data: await response.json() };
};
const ok = (result, status = 200) => {
  assert.equal(result.status, status, JSON.stringify(result.data));
  return result.data;
};

before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '7.0.14' } });
  await mongoose.connect(replica.getUri(), { dbName: 'batch_transfer_test' });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  await User.create({ username: 'admin', password: 'test-password', role: 'admin' });
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  token = ok(await request('/users/login', 'POST', { username: 'admin', password: 'test-password' })).token;
  sourceShop = ok(await request('/shops', 'POST', { name: 'Warehouse A', type: 'warehouse' }), 201)._id;
  destShop = ok(await request('/shops', 'POST', { name: 'Shop B', type: 'shop' }), 201)._id;
  prodA = ok(await request('/products', 'POST', { store: sourceShop, productName: 'Cable A', itemID: 'CABLE-A', sellingPriceUSD: 10, quantityInStock: 10 }), 201);
  prodB = ok(await request('/products', 'POST', { store: sourceShop, productName: 'Hub B', itemID: 'HUB-B', sellingPriceUSD: 25, quantityInStock: 5 }), 201);
}, { timeout: 1200000 });

after(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
  await mongoose.disconnect();
  if (replica) await replica.stop();
});

test('batch transfers move multiple products atomically, replay idempotently, and roll back on insufficient stock', async () => {
  const payload = {
    items: [
      { product: prodA._id, quantity: 3 },
      { product: prodB._id, quantity: 2 }
    ],
    destinationStore: destShop,
    reason: 'Initial batch'
  };
  const first = ok(await request('/transfers', 'POST', payload, 'batch-1'), 201);
  assert.equal(first.items.length, 2);
  assert.equal(first.items[0].quantity, 3);
  assert.equal(first.items[1].quantity, 2);

  // Idempotent replay returns the same batch without double-moving stock
  const replay = ok(await request('/transfers', 'POST', payload, 'batch-1'), 201);
  assert.equal(replay.items.length, 2);
  assert.equal(replay.items[0]._id, first.items[0]._id);
  assert.equal(replay.items[1]._id, first.items[1]._id);

  assert.equal((await Product.findById(prodA._id)).quantityInStock, 7);
  assert.equal((await Product.findById(prodB._id)).quantityInStock, 3);
  assert.equal((await Product.findOne({ store: destShop, itemID: 'CABLE-A' })).quantityInStock, 3);
  assert.equal((await Product.findOne({ store: destShop, itemID: 'HUB-B' })).quantityInStock, 2);

  // Insufficient stock on second item rolls back the entire batch
  const failed = await request('/transfers', 'POST', {
    items: [
      { product: prodA._id, quantity: 2 },
      { product: prodB._id, quantity: 99 }
    ],
    destinationStore: destShop,
    reason: 'Should fail'
  }, 'batch-fail');
  assert.equal(failed.status, 409);
  assert.equal((await Product.findById(prodA._id)).quantityInStock, 7);
  assert.equal((await Product.findById(prodB._id)).quantityInStock, 3);

  // Legacy single-product transfer remains supported
  const single = ok(await request('/transfers', 'POST', { product: prodA._id, destinationStore: destShop, quantity: 1, reason: 'Single' }, 'single-1'), 201);
  assert.equal(single.quantity, 1);
  assert.equal((await Product.findById(prodA._id)).quantityInStock, 6);
});
