const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
process.env.JWT_SECRET = 'media7-test-secret-not-for-production-123456789';
const app = require('../app');
const User = require('../models/User');
const Product = require('../models/Product');
const Transaction = require('../models/Transaction');
const StockMovement = require('../models/StockMovement');
let replica, server, base, adminToken, cashierToken, shop, otherShop, warehouse, product, cashierId;
let sequence = 0;
const request = async (path, { method = 'GET', body, token = adminToken, key } = {}) => {
  const response = await fetch(`${base}/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(method === 'POST' ? { 'Idempotency-Key': key || `test-${++sequence}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};
const ok = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.data)); return response.data; };
const sale = (overrides = {}) => ({ store: shop._id, items: [{ product: product._id, quantity: 1 }], currency: 'USD', amountReceivedUSD: 10, ...overrides });
before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '7.0.14' } });
  await mongoose.connect(replica.getUri(), { dbName: 'media7_test' });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  await User.create({ username: 'admin', password: 'a-secure-test-password', role: 'admin' });
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = ok(await request('/users/login', { method: 'POST', token: null, body: { username: 'admin', password: 'a-secure-test-password' } })).token;
  shop = ok(await request('/shops', { method: 'POST', body: { name: 'Shop 1', dualCurrency: true } }), 201);
  otherShop = ok(await request('/shops', { method: 'POST', body: { name: 'Shop 2' } }), 201);
  warehouse = ok(await request('/shops', { method: 'POST', body: { name: 'Warehouse', type: 'warehouse' } }), 201);
  ok(await request('/settings', { method: 'PATCH', body: { usdToLRD: 200 } }));
  product = ok(await request('/products', { method: 'POST', body: { itemID: 'SKU-1', productName: 'Test Item', category: 'Stationery', sellingPriceUSD: 10, quantityInStock: 100, restockLevel: 5, barcode: '123456', store: shop._id } }), 201);
  const cashier = ok(await request('/users', { method: 'POST', body: { username: 'cashier', password: 'cashier-test-password', shops: [shop._id] } }), 201);
  cashierId = cashier._id;
  cashierToken = ok(await request('/users/login', { method: 'POST', token: null, body: { username: 'cashier', password: 'cashier-test-password' } })).token;
}, { timeout: 1200000 });
after(async () => { if (server) await new Promise(resolve => server.close(resolve)); await mongoose.disconnect(); if (replica) await replica.stop(); });

test('inventory import endpoints require admin access', async () => {
  for (const path of ['/products/import', '/products/import/preview']) {
    assert.equal((await request(path, { method: 'POST', token: null, body: {} })).status, 401);
    assert.equal((await request(path, { method: 'POST', token: cashierToken, body: {} })).status, 403);
  }
});

test('five-character passwords work for admins and cashiers while length bounds and hashing remain enforced', async () => {
  const password = `0${require('node:crypto').randomBytes(2).toString('hex')}`;
  const account = await User.create({ username: 'short-password-admin', password, role: 'admin', active: false });
  assert.ok(account.password !== password);
  assert.ok(await account.comparePassword(password));
  const cashier = ok(await request('/users', { method: 'POST', body: { username: 'short-password-cashier', password, shops: [shop._id] } }), 201);
  assert.ok(!Object.hasOwn(cashier, 'password'));
  assert.ok(ok(await request('/users/login', { method: 'POST', token: null, body: { username: cashier.username, password, store: shop._id } })).token);
  assert.equal((await request('/users', { method: 'POST', body: { username: 'too-short', password: password.slice(0, 4) } })).status, 400);
  assert.equal((await request('/users', { method: 'POST', body: { username: 'too-long', password: 'x'.repeat(129) } })).status, 400);
  const replacement = require('node:crypto').randomBytes(3).toString('hex').slice(0, 5);
  ok(await request(`/users/${cashier._id}`, { method: 'PATCH', body: { password: replacement } }));
  const updated = await User.findById(cashier._id).select('+password +salt');
  assert.ok(await updated.comparePassword(replacement));
  assert.ok(!await updated.comparePassword(password));
});
test('multipart product uploads parse numeric fields and lazy-load images', async () => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ store: warehouse._id, itemID: 'UPLOAD', productName: 'Uploaded Item', category: 'Test', sellingPriceUSD: '2.50', quantityInStock: '3', restockLevel: '1' })) form.set(key, value);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1sAAAAASUVORK5CYII=', 'base64');
  form.set('image', new Blob([png], { type: 'image/png' }), 'item.png');
  const response = await fetch(`${base}/api/products`, { method: 'POST', headers: { Authorization: `Bearer ${adminToken}` }, body: form });
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  const uploaded = await response.json();
  assert.equal(uploaded.quantityInStock, 3);
  assert.equal(uploaded.sellingPriceUSD, 2.5);
  const inventory = ok(await request(`/products?store=${warehouse._id}`));
  assert.equal(inventory.items[0].image, undefined);
  assert.ok(ok(await request(`/products/${uploaded._id}/image`)).image.startsWith('data:image/png;base64,'));
  assert.equal((await request(`/products/${uploaded._id}`, { token: cashierToken })).status, 403);
});

test('public login selectors expose only active names and respect store assignments', async () => {
  const stores = ok(await request('/users/login/stores?limit=1', { token: null }));
  assert.equal(stores.items.length, 1);
  assert.equal(stores.pagination.hasMore, true);
  assert.deepEqual(Object.keys(stores.items[0]).sort(), ['_id', 'name']);
  const next = ok(await request(`/users/login/stores?limit=1&cursor=${stores.pagination.nextCursor}`, { token: null }));
  assert.notEqual(next.items[0]._id, stores.items[0]._id);
  const users = ok(await request(`/users/login/users?store=${shop._id}`, { token: null }));
  assert.ok(users.items.some(user => user.username === 'cashier'));
  assert.ok(users.items.some(user => user.username === 'admin'));
  for (const user of users.items) assert.deepEqual(Object.keys(user).sort(), ['_id', 'username']);
  const other = ok(await request(`/users/login/users?store=${otherShop._id}`, { token: null }));
  assert.ok(!other.items.some(user => user.username === 'cashier'));
  const admins = ok(await request('/users/login/users?store=admin', { token: null }));
  assert.deepEqual(admins.items.map(user => user.username), ['admin']);
  assert.equal((await request('/users/login/users', { token: null })).status, 400);
  assert.equal((await request('/users/login/stores?limit=101', { token: null })).status, 400);
  const Shop = require('../models/Shop');
  const inactive = await Shop.create({ name: 'Archived login shop', nameKey: 'archived login shop', active: false });
  assert.equal((await request(`/users/login/users?store=${inactive._id}`, { token: null })).status, 404);
  await User.create({ username: 'inactive-login-user', password: 'inactive-test-password', shops: [shop._id], active: false });
  assert.ok(!ok(await request(`/users/login/users?store=${shop._id}`, { token: null })).items.some(user => user.username === 'inactive-login-user'));
});
test('store-aware login rejects wrong assignments without changing password authentication', async () => {
  const body = { username: 'cashier', password: 'cashier-test-password' };
  assert.equal((await request('/users/login', { method: 'POST', token: null, body: { ...body, store: otherShop._id } })).status, 401);
  assert.equal((await request('/users/login', { method: 'POST', token: null, body: { ...body, store: 'admin' } })).status, 401);
  assert.equal((await request('/users/login', { method: 'POST', token: null, body: { ...body, store: shop._id, password: 'incorrect' } })).status, 401);
  assert.ok(ok(await request('/users/login', { method: 'POST', token: null, body: { ...body, store: shop._id } })).token);
});
test('all business endpoints require authentication', async () => {
  for (const path of ['/products', '/shops', '/expenses', '/returns', '/records/summary', '/settings']) assert.equal((await request(path, { token: null })).status, 401);
});
test('cashier permissions are enforced server-side', async () => {
  assert.equal((await request('/shops', { method: 'POST', token: cashierToken, body: { name: 'Forbidden' } })).status, 403);
  assert.equal((await request('/expenses', { token: cashierToken })).status, 403);
  assert.equal((await request(`/products?store=${otherShop._id}`, { token: cashierToken })).status, 403);
  assert.equal((await request('/products', { method: 'POST', token: cashierToken, body: {} })).status, 403);
  const visible = ok(await request(`/shops?cursor=ffffffffffffffffffffffff&limit=1`, { token: cashierToken }));
  assert.deepEqual(visible.items.map(item => item._id), [shop._id]);
});
test('multi-store cashiers can switch only among assigned active shops', async () => {
  const cashier = ok(await request('/users', { method: 'POST', body: { username: 'multi-store-cashier', password: 'multi-store-test-password', shops: [shop._id, otherShop._id], accessibleModules: User.modules } }), 201);
  const token = ok(await request('/users/login', { method: 'POST', token: null, body: { username: cashier.username, password: 'multi-store-test-password', store: shop._id } })).token;
  const first = ok(await request('/shops?limit=1', { token }));
  assert.equal(first.pagination.hasMore, true);
  const second = ok(await request(`/shops?limit=1&cursor=${first.pagination.nextCursor}`, { token }));
  assert.equal(second.pagination.hasMore, false);
  assert.deepEqual([...first.items, ...second.items].map(item => item._id).sort(), [shop._id, otherShop._id].sort());
  for (const assigned of [shop, otherShop]) {
    ok(await request(`/products?store=${assigned._id}`, { token }));
    ok(await request(`/records/summary?store=${assigned._id}`, { token }));
  }
  for (const path of ['/products', '/transactions', '/expenses', '/returns', '/transfers', '/records/movements', '/records/summary']) {
    assert.equal((await request(`${path}?store=${warehouse._id}`, { token })).status, 403, path);
  }
  assert.equal((await request('/transactions', { method: 'POST', token, body: sale({ store: warehouse._id }) })).status, 403);
  assert.ok(ok(await request('/shops')).items.some(item => item._id === warehouse._id));
  ok(await request(`/products?store=${warehouse._id}`));
  ok(await request(`/shops/${otherShop._id}`, { method: 'PATCH', body: { active: false } }));
  try { assert.deepEqual(ok(await request('/shops', { token })).items.map(item => item._id), [shop._id]); }
  finally { ok(await request(`/shops/${otherShop._id}`, { method: 'PATCH', body: { active: true } })); }
});
test('inventory supports bounded pagination, individual loading, name and barcode lookup', async () => {
  const found = ok(await request(`/products?store=${shop._id}&search=Test&limit=1`, { token: cashierToken }));
  assert.equal(found.items[0]._id, product._id);
  assert.equal(found.items[0].image, undefined);
  assert.equal(found.items[0].totalUSD, 1000);
  assert.equal(ok(await request(`/products?store=${shop._id}&barcode=123456`)).items.length, 1);
  assert.equal(ok(await request(`/products/${product._id}`)).productName, 'Test Item');
  assert.equal((await request(`/products?store=${shop._id}&limit=1000`)).status, 400);
  assert.equal((await request(`/products?store=${shop._id}&search=%5B`)).status, 200);
});
test('shop discount permission cannot be bypassed and totals ignore client prices', async () => {
  const before = (await Product.findById(product._id)).quantityInStock;
  assert.equal((await request('/transactions', { method: 'POST', body: sale({ discountUSD: 1 }), token: cashierToken })).status, 403);
  assert.equal((await Product.findById(product._id)).quantityInStock, before);
  const receipt = ok(await request('/transactions', { method: 'POST', body: sale({ totalUSD: 0.01, price: 0.01 }), token: cashierToken }), 201);
  assert.equal(receipt.totalUSD, 10);
  assert.equal((await Product.findById(product._id)).quantityInStock, before - 1);
});
test('discount rounding never allocates refund value to a free item', async () => {
  const items = [];
  for (let index = 0; index < 4; index++) {
    const item = ok(await request('/products', { method: 'POST', body: { store: otherShop._id, itemID: `ROUND-${index}`, productName: `Rounding ${index}`, category: 'Test', sellingPriceUSD: index === 3 ? 0 : 0.01, quantityInStock: 1 } }), 201);
    items.push({ product: item._id, quantity: 1 });
  }
  ok(await request(`/shops/${otherShop._id}`, { method: 'PATCH', body: { allowDiscounts: true } }));
  const receipt = ok(await request('/transactions', { method: 'POST', body: { store: otherShop._id, items, discountUSD: 0.02, currency: 'USD', amountReceivedUSD: 1 } }), 201);
  assert.equal(receipt.totalUSD, 0.01);
  assert.equal(receipt.productsSold[3].netLineUSD, 0);
  assert.equal(Math.round(receipt.productsSold.reduce((sum, line) => sum + line.netLineUSD, 0) * 100), 1);
});

test('mixed currency tender calculates change in the requested currency', async () => {
  const receipt = ok(await request('/transactions', { method: 'POST', body: sale({ currency: 'BOTH', amountReceivedUSD: 5, amountReceivedLRD: 1200, changeCurrency: 'LRD' }) }), 201);
  assert.equal(receipt.change, 200);
  assert.equal(receipt.totalLRD, 2000);
});
test('stock and money operations are idempotent', async () => {
  const before = (await Product.findById(product._id)).quantityInStock;
  const body = sale();
  const first = ok(await request('/transactions', { method: 'POST', body, key: 'repeated-sale' }), 201);
  const second = ok(await request('/transactions', { method: 'POST', body, key: 'repeated-sale' }), 201);
  assert.equal(first._id, second._id);
  assert.equal((await Product.findById(product._id)).quantityInStock, before - 1);
  assert.equal((await request('/transactions', { method: 'POST', body: sale({ amountReceivedUSD: 20 }), key: 'repeated-sale' })).status, 409);
});
test('transfers atomically move stock and create destination inventory', async () => {
  const before = (await Product.findById(product._id)).quantityInStock;
  const body = { product: product._id, destinationStore: otherShop._id, quantity: 7, reason: 'Supply shop' };
  const movement = ok(await request('/transfers', { method: 'POST', body, key: 'transfer-once' }), 201);
  ok(await request('/transfers', { method: 'POST', body, key: 'transfer-once' }), 201);
  assert.equal((await Product.findById(product._id)).quantityInStock, before - 7);
  assert.equal((await Product.findById(movement.destinationProduct)).quantityInStock, 7);
  assert.equal((await request('/transfers', { method: 'POST', body: { ...body, quantity: 999999 } })).status, 409);
  assert.equal((await Product.findById(product._id)).quantityInStock, before - 7);
  const transfers = ok(await request('/transfers'));
  assert.equal(transfers.items.find(item => String(item._id) === String(movement._id)).productName, 'Test Item');
});
test('partial returns honor discounted price and prevent over-return', async () => {
  ok(await request(`/shops/${shop._id}`, { method: 'PATCH', body: { allowDiscounts: true } }));
  const receipt = ok(await request('/transactions', { method: 'POST', body: sale({ items: [{ product: product._id, quantity: 3 }], discountUSD: 1, amountReceivedUSD: 30 }) }), 201);
  let total = 0;
  for (let i = 0; i < 3; i++) {
    const returned = ok(await request('/returns', { method: 'POST', body: { originalTransaction: receipt._id, items: [{ product: product._id, quantity: 1 }], reason: 'Customer return' } }), 201);
    total += returned.totalUSD;
    assert.equal(returned.refundUSD, returned.totalUSD);
  }
  assert.equal(Math.round(total * 100), 2900);
  assert.equal((await request('/returns', { method: 'POST', body: { originalTransaction: receipt._id, items: [{ product: product._id, quantity: 1 }], reason: 'Again' } })).status, 409);
  assert.ok(ok(await request('/returns')).items.every(item => item.type === 'return'));
});
test('sales assign sequential per-shop receipt numbers and support delivery fees and outside items', async () => {
  const first = ok(await request('/transactions', { method: 'POST', body: sale({ deliveryFeeUSD: 2, amountReceivedUSD: 12 }) }), 201);
  const second = ok(await request('/transactions', { method: 'POST', body: sale({ deliveryFeeUSD: 2, amountReceivedUSD: 12 }) }), 201);
  assert.equal(second.receiptNumber, first.receiptNumber + 1);
  assert.equal(first.totalUSD, 12);
  assert.ok(ok(await request(`/transactions/${String(first.receiptNumber).padStart(4, '0')}?store=${shop._id}`))._id === first._id);
  const otherProduct = ok(await request('/products', { method: 'POST', body: { itemID: 'OTHER-1', productName: 'Other Item', category: 'Test', sellingPriceUSD: 5, quantityInStock: 10, store: otherShop._id } }), 201);
  const otherSale = () => request('/transactions', { method: 'POST', body: sale({ store: otherShop._id, items: [{ product: otherProduct._id, quantity: 1 }] }) });
  const otherShopA = ok(await otherSale(), 201);
  const otherShopB = ok(await otherSale(), 201);
  assert.equal(otherShopB.receiptNumber, otherShopA.receiptNumber + 1);
  const external = ok(await request('/transactions', { method: 'POST', body: sale({ items: [{ external: true, name: 'Outside purchase', quantity: 2, priceUSD: 15, profitUSD: 6 }], amountReceivedUSD: 30 }) }), 201);
  const line = external.productsSold[0];
  assert.equal(line.external, true);
  assert.equal(line.productName, 'Outside purchase');
  assert.equal(external.profitUSD, 6);
  assert.equal(external.totalUSD, 30);
  assert.equal((await request('/transactions', { method: 'POST', body: sale({ items: [{ external: true, name: 'Bad', quantity: 1, priceUSD: 10, profitUSD: 20 }], amountReceivedUSD: 30 }) })).status, 400);
});
test('profit is tracked on sales and reduced by returns', async () => {
  const stocked = ok(await request('/products', { method: 'POST', body: { itemID: 'PROFIT-1', productName: 'Profit Item', category: 'Test', sellingPriceUSD: 10, unitCost: 6, quantityInStock: 5, store: shop._id } }), 201);
  const receipt = ok(await request('/transactions', { method: 'POST', body: sale({ items: [{ product: stocked._id, quantity: 2 }], deliveryFeeUSD: 1, amountReceivedUSD: 30 }) }), 201);
  assert.equal(receipt.profitUSD, 9);
  const returned = ok(await request('/returns', { method: 'POST', body: { originalTransaction: receipt._id, items: [{ product: stocked._id, quantity: 1 }], reason: 'Profit check' } }), 201);
  assert.equal(returned.profitUSD, -4);
  const summary = ok(await request(`/records/summary?store=${shop._id}`));
  const saleRow = summary.transactions.find(row => row._id === 'sale');
  const returnRow = summary.transactions.find(row => row._id === 'return');
  assert.ok(saleRow.profitUSD > 0);
  assert.ok(returnRow.profitUSD < 0);
});
test('admin can recalculate profit on transactions recorded without line costs', async () => {
  const costless = ok(await request('/products', { method: 'POST', body: { itemID: 'RECALC-1', productName: 'Recalc Item', category: 'Test', sellingPriceUSD: 10, unitCost: 0, quantityInStock: 5, store: shop._id } }), 201);
  const stale = ok(await request('/transactions', { method: 'POST', body: sale({ items: [{ product: costless._id, quantity: 2 }], amountReceivedUSD: 20 }) }), 201);
  assert.equal(stale.profitUSD, 20);
  ok(await request(`/products/${costless._id}`, { method: 'PATCH', body: { unitCost: 6 } }));
  const staleReturn = ok(await request('/returns', { method: 'POST', body: { originalTransaction: stale._id, items: [{ product: costless._id, quantity: 1 }], reason: 'Recalc check' } }), 201);
  assert.equal(staleReturn.profitUSD, -10);
  await Transaction.updateOne({ _id: stale._id }, { $set: { returnedUSD: 0, 'productsSold.0.returnedQuantity': 0 } });
  await Transaction.updateOne({ _id: staleReturn._id }, { $set: { totalUSD: 99, refundUSD: 99 } });
  const result = ok(await request('/records/recalculate-profit', { method: 'POST', body: { store: shop._id } }));
  assert.ok(result.updated >= 2);
  const fixedSale = ok(await request(`/transactions/${stale._id}`));
  assert.equal(fixedSale.profitUSD, 8);
  assert.equal(fixedSale.returnedUSD, 10);
  assert.equal(fixedSale.productsSold[0].returnedQuantity, 1);
  const fixedReturn = ok(await request(`/transactions/${staleReturn._id}`));
  assert.equal(fixedReturn.totalUSD, 10);
  assert.equal(fixedReturn.refundUSD, 10);
  assert.equal(fixedReturn.profitUSD, -4);
  assert.equal((await request('/records/recalculate-profit', { method: 'POST', token: cashierToken, body: { store: shop._id } })).status, 403);
});
test('invalid carts and insufficient tenders roll back stock and transactions', async () => {
  const before = (await Product.findById(product._id)).quantityInStock;
  const count = await Transaction.countDocuments();
  for (const body of [sale({ amountReceivedUSD: 1 }), sale({ items: [{ product: product._id, quantity: -1 }] }), sale({ items: [{ product: product._id, quantity: 1 }, { product: product._id, quantity: 1 }] })]) assert.equal((await request('/transactions', { method: 'POST', body })).status, 400);
  assert.equal((await Product.findById(product._id)).quantityInStock, before);
  assert.equal(await Transaction.countDocuments(), count);
});
test('simultaneous sales cannot oversell the final item', async () => {
  const last = ok(await request('/products', { method: 'POST', body: { itemID: 'LAST', productName: 'Last Item', category: 'Test', sellingPriceUSD: 1, quantityInStock: 1, store: shop._id } }), 201);
  const body = sale({ items: [{ product: last._id, quantity: 1 }] });
  const responses = await Promise.all([request('/transactions', { method: 'POST', body }), request('/transactions', { method: 'POST', body })]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  assert.equal((await Product.findById(last._id)).quantityInStock, 0);
});
test('bulk categories are admin-only, additive, normalized, persistent, and audited', async () => {
  const path = '/settings/categories';
  assert.equal((await request(path, { method: 'PATCH', token: null, body: { categories: ['Office'] } })).status, 401);
  assert.equal((await request(path, { method: 'PATCH', token: cashierToken, body: { categories: ['Office'] } })).status, 403);
  const added = ok(await request(path, { method: 'PATCH', body: { categories: [' Office ', 'Kitchen', 'office', '', '  '] } }));
  assert.deepEqual(added.categories, ['Office', 'Kitchen']);
  const repeated = ok(await request(path, { method: 'PATCH', body: { categories: ['OFFICE', ' Tools '] } }));
  assert.deepEqual(repeated.categories, ['Office', 'Kitchen', 'Tools']);
  assert.deepEqual(ok(await request('/settings', { token: cashierToken })).categories, repeated.categories);
  assert.equal(ok(await request('/settings')).usdToLRD, 200);
  const audit = await require('../models/AuditLog').findOne({ action: 'settings.categories.add', 'details.added': 'Tools' });
  assert.ok(audit);
  for (const categories of [[], [' '], 'Office', [null], [42], Array(501).fill('Office')]) {
    assert.equal((await request(path, { method: 'PATCH', body: { categories } })).status, 400);
  }
  await Promise.all(['Concurrent A', 'Concurrent B'].map(name => request(path, { method: 'PATCH', body: { categories: [name] } }).then(ok)));
  const saved = ok(await request('/settings')).categories;
  assert.ok(saved.includes('Concurrent A') && saved.includes('Concurrent B'));
  assert.equal((await Product.findById(product._id)).category, 'Stationery');
});
test('logo is stored as base64 and excluded from regular settings responses', async () => {
  const logo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1sAAAAASUVORK5CYII=';
  ok(await request('/settings', { method: 'PATCH', body: { logo } }));
  assert.equal(ok(await request('/settings')).logo, undefined);
  assert.equal(ok(await request('/settings/logo')).logo, logo);
  assert.equal((await request('/settings', { method: 'PATCH', body: { logo: 'data:image/png;base64,YWJj' } })).status, 400);
});
test('expenses and adjustments produce permanent records and correct zero totals', async () => {
  const body = { store: shop._id, category: 'Fuel', amount: 400, currency: 'LRD' };
  const expense = ok(await request('/expenses', { method: 'POST', body, key: 'expense-once' }), 201);
  assert.equal(expense.amountUSD, 2);
  assert.equal(ok(await request('/expenses', { method: 'POST', body, key: 'expense-once' }), 201)._id, expense._id);
  const remaining = (await Product.findById(product._id)).quantityInStock;
  ok(await request(`/products/${product._id}/stock`, { method: 'POST', body: { quantity: -remaining, reason: 'Stock count adjustment' } }), 201);
  assert.equal(ok(await request(`/products/${product._id}`)).totalUSD, 0);
  assert.ok((await StockMovement.countDocuments()) > 0);
  assert.ok(ok(await request('/records/audit')).items.length > 0);
  assert.equal(ok(await request('/records/summary')).expenses.totalUSD, 2);
});
test('revoking cashier access invalidates existing tokens and password fields never leak', async () => {
  const users = ok(await request('/users'));
  assert.ok(users.items.every(user => user.password === undefined && user.salt === undefined && user.tokenVersion === undefined));
  ok(await request(`/users/${cashierId}`, { method: 'PATCH', body: { active: false } }));
  assert.equal((await request('/users/me', { token: cashierToken })).status, 401);
});
test('relaxed forms accept numeric strings, optional metadata, and long descriptions', async () => {
  const store = ok(await request('/shops', { method: 'POST', body: { name: 'Long shop name '.repeat(20) } }), 201);
  const create = body => request('/products', { method: 'POST', body: { store: store._id, productName: 'Long product name '.repeat(20), sellingPriceUSD: '2.50', quantityInStock: '4', barcode: '', ...body } });
  const first = ok(await create({}), 201);
  const second = ok(await create({ category: null, barcode: null }), 201);
  assert.ok(first.itemID);
  assert.notEqual(first.itemID, second.itemID);
  assert.equal(first.category, '');
  assert.equal(first.quantityInStock, 4);
  const receipt = ok(await request('/transactions', { method: 'POST', body: { store: store._id, items: [{ product: first._id, quantity: '1' }], amountReceivedUSD: '5' } }), 201);
  assert.equal(receipt.totalUSD, 2.5);
  assert.equal(receipt.change, 2.5);
  ok(await request('/returns', { method: 'POST', body: { originalTransaction: receipt._id, items: [{ product: first._id, quantity: '1' }] } }), 201);
  ok(await request(`/products/${first._id}/stock`, { method: 'POST', body: { quantity: '1' } }), 201);
  ok(await request('/transfers', { method: 'POST', body: { product: first._id, destinationStore: warehouse._id, quantity: '1' } }), 201);
  const expense = ok(await request('/expenses', { method: 'POST', body: { store: store._id, amount: '1', description: 'Detailed description '.repeat(100) } }), 201);
  assert.equal(expense.category, '');
  assert.ok(expense.description.length > 1000);
  assert.equal((await create({ sellingPriceUSD: '-1' })).status, 400);
  assert.equal((await request('/transactions', { method: 'POST', body: { store: store._id, items: [{ product: first._id, quantity: '999' }], amountReceivedUSD: '9999' } })).status, 409);
});

test('offline sales preserve receipts, reject conflicts atomically, and replay only once', async () => {
  const store = ok(await request('/shops', { method: 'POST', body: { name: 'Offline reconciliation' } }), 201);
  const item = ok(await request('/products', { method: 'POST', body: { store: store._id, productName: 'Offline item', sellingPriceUSD: 10, quantityInStock: 5 } }), 201);
  const body = {
    store: store._id, items: [{ product: item._id, quantity: 1 }], currency: 'USD', amountReceivedUSD: 10,
    offlineReceipt: {
      version: 1, store: store._id, subtotalUSD: 10, discountUSD: 0, totalUSD: 10, totalLRD: 2000, exchangeRate: 200,
      currency: 'USD', paymentMethod: 'Cash', amountReceivedUSD: 10, amountReceivedLRD: 0, change: 0, changeCurrency: 'USD',
      productsSold: [{ product: item._id, productName: item.productName, itemID: item.itemID, quantity: 1, priceAtSaleUSD: 10, netUnitUSD: 10, netLineUSD: 10 }]
    }
  };
  const send = (payload = body, key = 'offline-original') => request('/transactions/offline', { method: 'POST', body: payload, key });
  assert.equal((await send({ ...body, offlineReceipt: undefined })).status, 400);
  assert.equal((await send({ ...body, offlineReceipt: { ...body.offlineReceipt, totalUSD: 0.01 } })).status, 409);
  assert.equal((await Product.findById(item._id)).quantityInStock, 5);
  const receipt = ok(await send(), 201);
  assert.equal(receipt.totalUSD, 10);
  assert.equal((await Product.findById(item._id)).quantityInStock, 4);
  ok(await request(`/products/${item._id}`, { method: 'PATCH', body: { sellingPriceUSD: 12 } }));
  ok(await request('/settings', { method: 'PATCH', body: { usdToLRD: 210 } }));
  try {
    assert.equal(ok(await send(), 201)._id, receipt._id);
    assert.equal((await send(body, 'offline-new-key')).status, 409);
    assert.equal((await Product.findById(item._id)).quantityInStock, 4);
    assert.equal(await Transaction.countDocuments({ store: store._id }), 1);
    assert.equal(await StockMovement.countDocuments({ store: store._id, type: 'sale' }), 1);
  } finally {
    ok(await request('/settings', { method: 'PATCH', body: { usdToLRD: 200 } }));
    ok(await request(`/products/${item._id}`, { method: 'PATCH', body: { sellingPriceUSD: 10 } }));
  }
  assert.equal((await send({ ...body, amountReceivedUSD: 20 }, 'offline-original')).status, 409);
  const account = ok(await request('/users', { method: 'POST', body: { username: 'offline-cashier', password: 'offline-password', shops: [store._id] } }), 201);
  const token = ok(await request('/users/login', { method: 'POST', token: null, body: { username: account.username, password: 'offline-password' } })).token;
  assert.equal((await request('/transactions/offline', { method: 'POST', token, body: { ...body, store: shop._id }, key: 'offline-wrong-shop' })).status, 403);
  ok(await request(`/users/${account._id}`, { method: 'PATCH', body: { accessibleModules: [] } }));
  assert.equal((await request('/transactions/offline', { method: 'POST', token, body, key: 'offline-revoked' })).status, 401);
});
