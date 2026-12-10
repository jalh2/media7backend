const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
const { atomic, audit, scope, activeShop, once } = require('../utils/operations');
const offlineSession = require('../utils/offlineSession');
const { text, optionalText, number, id, fail, pick, list, escapeRegex, money } = require('../utils/validation');
const { image } = require('../middleware/upload');

const fields = req => {
  const data = pick(req.body, ['itemID', 'productName', 'category', 'sellingPriceUSD', 'unitCost', 'sellingPriceLRD', 'unitCostLRD', 'restockLevel', 'barcode', 'active']);
  if (data.productName !== undefined) data.productName = text(data.productName, 'productName');
  if (data.itemID !== undefined) {
    data.itemID = optionalText(data.itemID, 'itemID');
    if (!data.itemID) delete data.itemID;
  }
  if (data.category !== undefined) data.category = optionalText(data.category, 'category');
  if (data.barcode !== undefined) data.barcode = optionalText(data.barcode, 'barcode') || undefined;
  for (const field of ['sellingPriceLRD', 'unitCostLRD']) if (data[field] === '' || data[field] === null) data[field] = undefined;
  for (const field of ['sellingPriceUSD', 'unitCost', 'sellingPriceLRD', 'unitCostLRD', 'restockLevel']) if (data[field] !== undefined) data[field] = number(data[field], field, 0, field === 'restockLevel');
  for (const field of ['sellingPriceUSD', 'unitCost', 'sellingPriceLRD', 'unitCostLRD']) if (data[field] !== undefined) data[field] = money(data[field]);
  if (data.active !== undefined && typeof data.active !== 'boolean') fail(400, 'active must be boolean');
  if (data.productName) data.nameKey = data.productName.toLowerCase();
  const value = image(req.file, req.body.image);
  if (value !== undefined) data.image = value;
  return data;
};
const getProducts = async (req, res) => {
  const filter = { ...scope(req, req.query.store), active: true };
  if (req.query.search) filter.nameKey = { $regex: escapeRegex(text(req.query.search, 'search').toLowerCase()) };
  if (req.query.barcode) filter.barcode = text(req.query.barcode, 'barcode');
  if (req.query.category) filter.category = text(req.query.category, 'category');
  if (req.query.lowStock === 'true') filter.$expr = { $lte: ['$quantityInStock', '$restockLevel'] };
  const result = await list(Product, filter, req.query);
  const pictured = await Product.find({ _id: { $in: result.items.map(product => product._id) }, image: { $exists: true, $nin: [null, ''] } }).select('_id').lean();
  const hasImage = new Set(pictured.map(product => String(product._id)));
  result.items = result.items.map(product => ({ ...product, hasImage: hasImage.has(String(product._id)), totalUSD: money(product.quantityInStock * product.sellingPriceUSD), sellingPriceLRD: product.sellingPriceLRD ?? null }));
  res.json(result);
};
const findProduct = async req => {
  const product = await Product.findById(id(req.params.id));
  if (!product) fail(404, 'Product not found');
  scope(req, String(product.store));
  return product;
};
const getProductById = async (req, res) => res.json(await findProduct(req));
const getImage = async (req, res) => { const product = await findProduct(req); res.json({ image: (await Product.findById(product._id).select('+image')).image || null }); };
const createProduct = async (req, res) => {
  const store = scope(req, req.body.store).store;
  const data = fields(req);
  const quantity = number(req.body.quantityInStock ?? 0, 'quantityInStock', 0, true);
  const product = await atomic(async session => {
    await activeShop(store, session);
    const product = new Product({ ...data, store, quantityInStock: quantity });
    await product.save({ session });
    await StockMovement.create([{ type: 'opening', product: product._id, store, quantity, before: 0, after: quantity, actor: req.user._id, reason: 'Opening inventory' }], { session });
    await audit(req, session, 'product.create', 'Product', product, { itemID: product.itemID, quantity });
    return product;
  });
  res.status(201).json(product);
};
const updateProduct = async (req, res) => {
  if (req.body.quantityInStock !== undefined || req.body.store !== undefined) fail(400, 'Use stock adjustments or transfers to change inventory');
  const data = fields(req);
  const product = await atomic(async session => {
    const product = await Product.findById(id(req.params.id)).session(session);
    if (!product) fail(404, 'Product not found');
    scope(req, String(product.store));
    await activeShop(product.store, session);
    const before = pick(product, ['productName', 'category', 'sellingPriceUSD', 'unitCost', 'sellingPriceLRD', 'unitCostLRD', 'restockLevel', 'barcode', 'active']);
    Object.assign(product, data);
    await product.save({ session });
    await audit(req, session, 'product.update', 'Product', product, { before, after: pick(product, Object.keys(before)), imageChanged: data.image !== undefined });
    return product;
  });
  res.json(product);
};
const changeStock = async (req, res) => {
  const delta = number(req.body.quantity, 'quantity', -1e9, true);
  if (!delta) fail(400, 'quantity must be a nonzero integer');
  const reason = optionalText(req.body.reason, 'reason');
  const result = await once(StockMovement, req, async (session, key) => {
    const product = await Product.findById(id(req.params.id)).session(session);
    if (!product?.active) fail(404, 'Active product not found');
    scope(req, String(product.store));
    await activeShop(product.store, session);
    const before = product.quantityInStock;
    product.quantityInStock += delta;
    if (product.quantityInStock < 0) fail(409, 'Insufficient stock');
    await product.save({ session });
    const [movement] = await StockMovement.create([{ ...key, type: delta > 0 ? 'restock' : 'adjustment', product: product._id, store: product.store, quantity: delta, before, after: product.quantityInStock, reason }], { session });
    await audit(req, session, 'stock.adjust', 'StockMovement', movement, { quantity: delta, reason });
    return movement;
  });
  res.status(201).json(result);
};
const transferStock = async (req, res) => {
  const isBatch = Array.isArray(req.body.items);
  const destinationStore = id(req.body.destinationStore, 'destinationStore');
  const reason = optionalText(req.body.reason, 'reason');
  const requested = isBatch
    ? (() => {
        if (!req.body.items.length || req.body.items.length > 100) fail(400, 'items must contain 1 to 100 products');
        const seen = new Set();
        return req.body.items.map(item => {
          if (!item || typeof item !== 'object') fail(400, 'Invalid transfer item');
          const product = id(item.product, 'product');
          if (seen.has(product)) fail(400, 'Duplicate transfer product');
          seen.add(product);
          return { product, quantity: number(item.quantity, 'quantity', 1, true) };
        });
      })()
    : [{ product: id(req.body.product, 'product'), quantity: number(req.body.quantity, 'quantity', 1, true) }];
  const first = await once(StockMovement, req, async (session, key) => {
    const entries = [];
    let sourceStore = null;
    for (const item of requested) {
      const source = await Product.findById(item.product).select('+image').session(session);
      if (!source?.active) fail(404, 'Active product not found');
      const store = String(source.store);
      if (sourceStore === null) {
        scope(req, store);
        if (store === destinationStore) fail(400, 'Source and destination must differ');
        sourceStore = store;
      } else if (store !== sourceStore) {
        fail(400, 'All transferred products must belong to the same source shop');
      }
      entries.push({ source, quantity: item.quantity });
    }
    for (const shop of [sourceStore, destinationStore].sort()) await activeShop(shop, session);
    const movements = [];
    for (let index = 0; index < entries.length; index++) {
      const { source, quantity } = entries[index];
      if (source.quantityInStock < quantity) fail(409, `Insufficient stock for ${source.productName}`);
      let destination = await Product.findOne({ store: destinationStore, itemID: source.itemID }).session(session);
      if (destination && (!destination.active || destination.barcode !== source.barcode)) fail(409, `Destination inventory does not match ${source.productName}`);
      if (!destination) destination = new Product({ ...pick(source, ['itemID', 'productName', 'nameKey', 'category', 'sellingPriceUSD', 'unitCost', 'sellingPriceLRD', 'unitCostLRD', 'restockLevel', 'barcode', 'image']), store: destinationStore });
      const before = source.quantityInStock;
      const destinationBefore = destination.quantityInStock;
      source.quantityInStock -= quantity;
      destination.quantityInStock += quantity;
      await source.save({ session });
      await destination.save({ session });
      const movementKey = index === 0 ? { ...key, ...(isBatch ? { batchKey: key.idempotencyKey } : {}) } : { actor: key.actor, batchKey: key.idempotencyKey };
      const [movement] = await StockMovement.create([{ ...movementKey, type: 'transfer', product: source._id, store: source.store, destinationStore, destinationProduct: destination._id, quantity, before, after: source.quantityInStock, reason }], { session });
      await audit(req, session, 'stock.transfer', 'StockMovement', movement, { destinationStore, destinationBefore, destinationAfter: destination.quantityInStock, ...(isBatch ? { batchCount: entries.length } : {}) });
      movements.push(movement);
    }
    return movements[0];
  });
  if (!isBatch) return res.status(201).json(first);
  const query = StockMovement.find({ actor: req.user._id, batchKey: first.idempotencyKey }).sort({ _id: 1 });
  const activeSession = offlineSession.getStore();
  if (activeSession) query.session(activeSession);
  const items = await query;
  res.status(201).json({ _id: first._id, store: first.store, destinationStore: first.destinationStore, reason: first.reason, createdAt: first.createdAt, items });
};
module.exports = { getProducts, getProductById, getImage, createProduct, updateProduct, changeStock, transferStock };
