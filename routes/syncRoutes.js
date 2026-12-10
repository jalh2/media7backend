const router = require('express').Router();
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const mongoose = require('mongoose');
const { protect } = require('../middleware/authMiddleware');
const { fail, id, list } = require('../utils/validation');
const { scope, audit } = require('../utils/operations');
const context = require('../utils/offlineSession');
const Operation = require('../models/OfflineOperation');
const Identity = require('../models/OfflineIdentity');
const Device = require('../models/OfflineDevice');
const Product = require('../models/Product');
const Shop = require('../models/Shop');
const User = require('../models/User');
const Settings = require('../models/Settings');
const Transaction = require('../models/Transaction');
const Expense = require('../models/Expense');
const Movement = require('../models/StockMovement');
const Audit = require('../models/AuditLog');
const controllers = Object.fromEntries(['product', 'transaction', 'expense', 'shop', 'user', 'settings'].map(name => [name, require(`../controllers/${name}Controller`)]));
const plain = value => JSON.parse(JSON.stringify(value));
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value ?? null);
const allowed = (user, modules) => user.role === 'admin' || modules.some(module => user.accessibleModules.includes(module));
const identity = async () => {
  let saved = await Identity.findById('company').select('+privateKey');
  if (saved) return saved;
  const keys = await promisify(crypto.generateKeyPair)('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  try { saved = await Identity.create({ _id: 'company', serverId: crypto.randomUUID(), publicKey: keys.publicKey.toString('base64'), privateKey: keys.privateKey }); }
  catch (error) { if (error.code !== 11000) throw error; saved = await Identity.findById('company').select('+privateKey'); }
  return saved;
};
router.post('/device/register', protect, async (req, res) => {
  if (req.user.role !== 'admin') fail(403, 'An administrator must enroll this PC');
  const id = crypto.randomUUID(), secret = crypto.randomBytes(32).toString('hex');
  await Device.create({ _id: id, secretHash: crypto.createHash('sha256').update(secret).digest('hex') });
  res.json({ credential: `${id}.${secret}` });
});
router.post('/device/revoke', protect, async (req, res) => {
  if (req.user.role !== 'admin') fail(403, 'An administrator must revoke device enrollment');
  const device = req.body.device;
  if (typeof device !== 'string' || !/^[a-f\d-]{36}$/i.test(device)) fail(400, 'Invalid device');
  const result = await Device.updateOne({ _id: device }, { $set: { active: false, actors: {} } });
  res.json({ revoked: result.modifiedCount > 0 });
});
router.use(async (req, res, next) => {
  if (!req.path.startsWith('/device/')) return next();
  req.url = req.url.slice('/device'.length);
  const credential = req.get('Authorization')?.match(/^Device ([a-f\d-]{36})\.([a-f\d]{64})$/i);
  if (!credential) fail(401, 'This PC must be enrolled before device synchronization');
  const device = await Device.findById(credential[1]).select('+secretHash');
  const hash = crypto.createHash('sha256').update(credential[2]).digest('hex');
  if (!device?.active || !device.secretHash || !crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(device.secretHash, 'hex'))) fail(401, 'Device enrollment is invalid or revoked');
  if (req.method === 'POST' && req.path === '/grant') {
    const token = req.body.token;
    if (typeof token !== 'string' || token.length > 4096) fail(400, 'Online authentication required');
    const authentication = { get: name => name.toLowerCase() === 'authorization' ? `Bearer ${token}` : undefined };
    await protect(authentication, res, () => {});
    await device.updateOne({ $set: { [`actors.${authentication.user._id}`]: authentication.user.tokenVersion } });
    return res.json({ actor: String(authentication.user._id) });
  }
  if ((req.method === 'POST' && req.path === '/operations') || (req.method === 'GET' && req.path === '/profile')) {
    const actor = id(req.method === 'POST' ? req.body.actor : req.query.actor, 'actor');
    const user = await User.findById(actor).select('+tokenVersion');
    if (!user?.active || device.actors.get(actor) !== user.tokenVersion) fail(401, 'Sign in online again to authorize this account on this PC');
    req.user = user;
    if (req.method === 'GET') return res.json(user);
    req.body = req.body.operation;
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) fail(400, 'Invalid device operation');
  } else {
    if (req.method !== 'GET' || !/^\/(capabilities|data|images\/[a-f\d]{24}|shops|settings|logo)$/.test(req.path)) fail(403, 'Device credentials cannot perform this action');
    req.user = { role: 'admin', accessibleModules: [] };
    if (req.path === '/shops') return res.json(await list(Shop, {}, req.query));
    if (req.path === '/settings') return controllers.settings.getSettings(req, res);
    if (req.path === '/logo') return controllers.settings.getLogo(req, res);
  }
  req.offlineDevice = true;
  req.url = req.originalUrl.slice(req.originalUrl.indexOf('/device') + '/device'.length);
  next();
});
router.use((req, res, next) => req.offlineDevice ? next() : protect(req, res, next));
router.get('/capabilities', async (req, res) => {
  const saved = await identity();
  res.json({ protocol: 2, serverId: saved.serverId, publicKey: saved.publicKey });
});
router.get('/data', async (req, res) => {
  const tables = {
    products: [Product, ['inventory', 'cashier', 'transfers', 'returns']],
    transactions: [Transaction, ['cashier', 'returns', 'records', 'records:transactions']],
    expenses: [Expense, ['expense']],
    movements: [Movement, ['transfers', 'records', 'records:movements']], audit: [Audit, ['records:audit']], users: [User, []]
  };
  const entry = tables[req.query.collection];
  if (!entry || !allowed(req.user, entry[1])) fail(403, 'Offline collection access denied');
  const filter = ['users', 'audit'].includes(req.query.collection) ? {} : scope(req, req.query.store, false);
  if (req.query.collection === 'transactions' && !allowed(req.user, ['returns', 'records', 'records:transactions'])) filter.actor = req.user._id;
  if (req.query.collection === 'movements' && filter.store) {
    const store = filter.store; delete filter.store; filter.$or = [{ store }, { destinationStore: store }];
  }
  const result = await list(entry[0], filter, req.query);
  if (req.query.collection === 'products') {
    const images = await Product.find({ _id: { $in: result.items.map(item => item._id) }, image: { $exists: true, $nin: [null, ''] } }).select('_id').lean();
    const pictured = new Set(images.map(item => String(item._id)));
    result.items = result.items.map(item => ({ ...item, hasImage: pictured.has(String(item._id)) }));
  }
  res.json(result);
});
router.get('/images/:id', async (req, res) => {
  if (!allowed(req.user, ['inventory', 'cashier', 'transfers', 'returns', 'records'])) fail(403, 'Image access denied');
  const product = await Product.findById(id(req.params.id)).select('+image');
  if (!product) fail(404, 'Product not found');
  scope(req, String(product.store));
  res.json({ image: product.image || null });
});
const routes = [
  ['POST', /^\/products$/, 'product', 'createProduct', [], Product],
  ['PATCH', /^\/products\/([a-f\d]{24})$/, 'product', 'updateProduct', [], Product],
  ['POST', /^\/products\/([a-f\d]{24})\/stock$/, 'product', 'changeStock', [], null],
  ['POST', /^\/transactions$/, 'transaction', 'createSale', ['cashier'], null],
  ['POST', /^\/returns$/, 'transaction', 'createReturn', ['returns'], null],
  ['POST', /^\/transfers$/, 'product', 'transferStock', ['transfers'], null],
  ['POST', /^\/expenses$/, 'expense', 'createExpense', ['expense'], null],
  ['POST', /^\/shops$/, 'shop', 'createShop', [], Shop],
  ['PATCH', /^\/shops\/([a-f\d]{24})$/, 'shop', 'updateShop', [], Shop],
  ['POST', /^\/users$/, 'user', 'createUser', [], User],
  ['PATCH', /^\/users\/([a-f\d]{24})$/, 'user', 'updateUser', [], User],
  ['PATCH', /^\/settings$/, 'settings', 'updateSettings', [], Settings],
  ['PATCH', /^\/settings\/categories$/, 'settings', 'addCategories', [], null]
];
const compareResult = (expected, actual, path) => {
  let fields = [];
  if (path === '/transactions') fields = ['store', 'subtotalUSD', 'discountUSD', 'deliveryFeeUSD', 'profitUSD', 'totalUSD', 'totalLRD', 'exchangeRate', 'currency', 'paymentMethod', 'amountReceivedUSD', 'amountReceivedLRD', 'change', 'changeCurrency'];
  else if (path === '/returns') fields = ['store', 'totalUSD', 'totalLRD', 'exchangeRate', 'currency', 'refundUSD'];
  else if (path === '/expenses') fields = ['store', 'amountUSD', 'amountLRD', 'exchangeRate', 'originalCurrency'];
  else if (path === '/transfers') fields = Array.isArray(expected.items) ? ['store', 'destinationStore'] : ['store', 'product', 'quantity', 'destinationStore'];
  else if (path.endsWith('/stock')) fields = ['store', 'product', 'quantity'];
  const modern = expected.currencyVersion !== undefined;
  if (modern && ['/transactions', '/returns'].includes(path)) fields.push('currencyVersion', 'dualCurrency', 'pricingCurrency', 'profitUSD', 'profitLRD');
  if (modern && path === '/transactions') fields.push('subtotalLRD', 'discountLRD', 'deliveryFeeLRD', 'changeUSD', 'changeLRD');
  for (const field of fields) {
    if (expected[field] === undefined || canonical(expected[field]) !== canonical(actual[field])) fail(409, `Offline conflict: ${field} changed; administrator review required`);
  }
  if (['/transactions', '/returns'].includes(path)) {
    const lines = value => value?.map(item => Object.fromEntries(['product', 'productName', 'itemID', 'quantity', 'priceAtSaleUSD', 'netUnitUSD', 'netLineUSD', ...(modern ? ['unitCostUSD', 'priceAtSaleLRD', 'unitCostLRD', 'netUnitLRD', 'netLineLRD', 'costLineUSD', 'costLineLRD'] : [])].map(key => [key, item[key]])));
    if (canonical(lines(expected.productsSold)) !== canonical(lines(actual.productsSold))) fail(409, 'Offline conflict: sale/return lines changed');
  }
  if (path === '/transfers' && Array.isArray(expected.items)) {
    const lines = value => value?.map(item => Object.fromEntries(['store', 'product', 'quantity', 'destinationStore'].map(key => [key, item[key]])));
    if (canonical(lines(expected.items)) !== canonical(lines(actual.items))) fail(409, 'Offline conflict: transfer items changed');
  }
};
router.post('/operations', async (req, res) => {
  const input = req.body;
  if (input.protocol !== 2 || typeof input.key !== 'string' || !input.key || input.key.length > 100 || !input.body || typeof input.body !== 'object' || Array.isArray(input.body) || !input.expected || !input.before || typeof input.path !== 'string') fail(400, 'Invalid offline operation');
  if (req.get('Idempotency-Key') !== input.key) fail(400, 'A matching Idempotency-Key header is required');
  const route = routes.find(entry => entry[0] === input.method && entry[1].test(input.path));
  if (!route || !allowed(req.user, route[4])) fail(403, 'Offline operation access denied');
  const savedIdentity = await identity();
  if (input.serverId !== savedIdentity.serverId) fail(409, 'Offline workspace belongs to another database');
  const hash = crypto.createHash('sha256').update(canonical(input)).digest('hex');
  const lookup = { actor: req.user._id, key: input.key };
  const replay = saved => { if (saved.hash !== hash) fail(409, 'Offline key already used for different content'); return saved.result; };
  const previous = await Operation.findOne(lookup);
  if (previous) return res.json(replay(previous));
  let result;
  try {
    result = await mongoose.connection.transaction(session => context.run(session, async () => {
      const previous = await Operation.findOne(lookup).session(session);
      if (previous) return replay(previous);
      const body = { ...input.body };
      if (body.password !== undefined) fail(400, 'Offline passwords must be encrypted');
      if (body.passwordCiphertext !== undefined) {
        if (route[2] !== 'user' || typeof body.passwordCiphertext !== 'string') fail(400, 'Invalid encrypted password');
        try {
          const sealed = JSON.parse(body.passwordCiphertext);
          const key = crypto.privateDecrypt({ key: savedIdentity.privateKey, oaepHash: 'sha256', padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, Buffer.from(sealed.key, 'base64'));
          const data = Buffer.from(sealed.data, 'base64');
          const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
          decipher.setAuthTag(data.subarray(-16));
          body.password = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString('utf8');
        } catch { fail(400, 'Unable to decrypt offline password; re-enroll online'); }
        delete body.passwordCiphertext;
      }
      const match = input.path.match(route[1]);
      if (input.method === 'PATCH' && route[5]) {
        const targetId = route[5] === Settings ? 'company' : id(match[1]);
        const current = await route[5].findById(targetId).select(route[5] === Product ? '+image' : route[5] === Settings ? '+logo' : '').session(session);
        if (!current && route[5] !== Settings) fail(404, 'Offline update target no longer exists');
        const allowedFields = { product: ['itemID', 'productName', 'category', 'sellingPriceUSD', 'unitCost', 'sellingPriceLRD', 'unitCostLRD', 'restockLevel', 'barcode', 'active', 'image'], shop: ['name', 'type', 'allowDiscounts', 'dualCurrency', 'active'], user: ['username', 'shops', 'accessibleModules', 'recordMetrics', 'active'], settings: ['companyName', 'displayCurrency', 'usdToLRD', 'logo'] }[route[2]];
        const fields = allowedFields.filter(field => body[field] !== undefined);
        if (body.password !== undefined) fields.push('updatedAt');
        const currentData = current ? plain(current) : route[5] === Settings ? { companyName: 'Media 7 Plus Liberia', displayCurrency: 'USD', usdToLRD: null, categories: [], logo: null } : {};
        for (const field of fields) {
          const actual = currentData[field] ?? null;
          const matches = ['image', 'logo'].includes(field) && input.before[field]?.sha256 ? crypto.createHash('sha256').update(actual || '').digest('hex') === input.before[field].sha256 : canonical(input.before[field]) === canonical(actual);
          if (!(field in input.before) || !matches) fail(409, `Offline conflict: ${field} was edited online`);
        }
      }
      const forwarded = { body, params: match[1] ? { id: match[1] } : {}, user: req.user, originalUrl: `/api${input.path}`, get: name => name.toLowerCase() === 'idempotency-key' ? input.key : req.get(name) };
      let document;
      const output = { status: () => output, json: value => { document = plain(value); } };
      await controllers[route[2]][route[3]](forwarded, output);
      if (!document) fail(500, 'Offline operation produced no result');
      compareResult(input.expected, document, input.path);
      const financialModel = ['/transactions', '/returns'].includes(input.path) ? Transaction : input.path === '/expenses' ? Expense : input.path === '/transfers' || input.path.endsWith('/stock') ? Movement : null;
      if (financialModel) {
        const occurredAt = new Date(input.expected.createdAt);
        if (!Number.isFinite(occurredAt.getTime())) fail(400, 'Offline recording time is invalid');
        const recorded = { offlineCreatedAt: occurredAt };
        if (financialModel === Transaction) {
          if (typeof input.expected._id !== 'string' || !input.expected._id || input.expected._id.length > 100) fail(400, 'Offline receipt reference is required');
          recorded.offlineReference = input.expected._id;
          document.offlineReference = input.expected._id;
        }
        if (financialModel === Movement && input.path === '/transfers' && Array.isArray(document.items)) {
          await Movement.updateMany({ _id: { $in: document.items.map(item => item._id) } }, { $set: recorded }, { session });
          document.items = document.items.map(item => ({ ...item, offlineCreatedAt: occurredAt.toISOString() }));
        } else {
          await financialModel.updateOne({ _id: document._id }, { $set: recorded }, { session });
        }
        if (financialModel === Transaction) await Movement.updateMany({ transaction: document._id }, { $set: { offlineCreatedAt: occurredAt } }, { session });
        document.offlineCreatedAt = occurredAt.toISOString();
      }
      await Operation.create([{ ...lookup, hash, result: document }], { session });
      await audit(req, session, 'offline.sync', 'OfflineOperation', { _id: input.key, store: document.store }, { path: input.path, key: input.key });
      return document;
    }));
  } catch (error) {
    if (error.code !== 11000) throw error;
    const saved = await Operation.findOne(lookup);
    if (!saved) throw error;
    result = replay(saved);
  }
  res.json(result);
});
router.post('/review', async (req, res) => {
  if (req.user.role !== 'admin') fail(403, 'Administrator review required');
  const actor = id(req.body.actor, 'actor');
  if (typeof req.body.key !== 'string' || !req.body.key || typeof req.body.reason !== 'string' || !req.body.reason.trim()) fail(400, 'Operation key and review reason are required');
  await mongoose.connection.transaction(session => audit(req, session, 'offline.review', 'OfflineOperation', { _id: req.body.key }, { actor, reason: req.body.reason.trim(), decision: 'retry unchanged after correction' }));
  res.json({ reviewedBy: String(req.user._id), reviewedAt: new Date().toISOString(), reason: req.body.reason.trim(), actor, key: req.body.key });
});
module.exports = router;
