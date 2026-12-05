const readExcel = require('read-excel-file/node');
const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
const InventoryImport = require('../models/InventoryImport');
const { scope, activeShop, once, audit } = require('../utils/operations');
const { fail, text, optionalText, number, money } = require('../utils/validation');
const UPDATABLE = ['quantityInStock', 'unitCost', 'sellingPriceUSD', 'category'];
const HEADER_COLUMNS = { MODELS: 'productName', QTY: 'quantityInStock', 'U PRICE': 'unitCost', 'SELLING PRICE': 'sellingPriceUSD' };
const parseRows = rows => {
  const header = rows[0]?.map(value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim()) || [];
  const columns = {};
  for (const [name, field] of Object.entries(HEADER_COLUMNS)) {
    const index = header.indexOf(name);
    if (index >= 0) columns[field] = index;
  }
  if (columns.productName === undefined) fail(400, 'Expected a MODELS header in the first row');
  const products = [];
  for (let index = 1; index < rows.length; index++) {
    const row = rows[index];
    const name = row[columns.productName];
    if (Object.values(columns).every(column => row[column] == null || row[column] === '')) continue;
    const label = String(name ?? '').trim().toUpperCase();
    if (!label || label === 'TOTAL') continue;
    const item = { productName: text(name, `MODELS at row ${index + 1}`) };
    if (columns.quantityInStock !== undefined && row[columns.quantityInStock] != null && row[columns.quantityInStock] !== '') item.quantityInStock = number(row[columns.quantityInStock], `QTY at row ${index + 1}`, 0, true);
    if (columns.unitCost !== undefined && row[columns.unitCost] != null && row[columns.unitCost] !== '') item.unitCost = money(number(row[columns.unitCost], `U PRICE at row ${index + 1}`));
    if (columns.sellingPriceUSD !== undefined && row[columns.sellingPriceUSD] != null && row[columns.sellingPriceUSD] !== '') item.sellingPriceUSD = money(number(row[columns.sellingPriceUSD], `SELLING PRICE at row ${index + 1}`));
    products.push(item);
  }
  if (!products.length || products.length > 500) fail(400, 'Import must contain between 1 and 500 products');
  return products;
};
const validateArchive = buffer => {
  let end = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65557); offset--) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0) fail(400, 'Invalid XLSX archive');
  const entries = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  let size = 0;
  if (entries > 200 || entries === 0) fail(400, 'Workbook contains too many entries');
  for (let index = 0; index < entries; index++) {
    if (offset + 46 > end || buffer.readUInt32LE(offset) !== 0x02014b50) fail(400, 'Invalid XLSX archive');
    size += buffer.readUInt32LE(offset + 24);
    if (size > 10 * 1024 * 1024) fail(400, 'Expanded workbook must be at most 10 MB');
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
};
const readWorkbook = body => {
  const encoded = body.file;
  if (typeof encoded !== 'string' || encoded.length > 1400000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) fail(400, 'Choose an XLSX file up to 1 MB');
  const buffer = Buffer.from(encoded, 'base64');
  validateArchive(buffer);
  return buffer;
};
const preview = async (req, res) => {
  const store = scope(req, req.body.store).store;
  let rows;
  try { rows = (await readExcel(readWorkbook(req.body)))[0]?.data || []; }
  catch { fail(400, 'Unable to read XLSX workbook'); }
  const items = parseRows(rows);
  const existing = await Product.find({ store, nameKey: { $in: items.map(item => item.productName.toLowerCase()) } }).select('nameKey').lean();
  const matched = new Set(existing.map(product => product.nameKey));
  res.json({ items: items.map(item => ({ ...item, existing: matched.has(item.productName.toLowerCase()) })) });
};
const item = (entry, index) => {
  const parsed = { productName: text(entry?.productName, `productName at row ${index + 1}`) };
  if (entry?.quantityInStock !== undefined) parsed.quantityInStock = number(entry.quantityInStock, `quantityInStock at row ${index + 1}`, 0, true);
  if (entry?.unitCost !== undefined) parsed.unitCost = money(number(entry.unitCost, `unitCost at row ${index + 1}`));
  if (entry?.sellingPriceUSD !== undefined) parsed.sellingPriceUSD = money(number(entry.sellingPriceUSD, `sellingPriceUSD at row ${index + 1}`));
  if (entry?.category !== undefined) parsed.category = optionalText(entry.category, `category at row ${index + 1}`);
  return parsed;
};
const commit = async (req, res) => {
  const store = scope(req, req.body.store).store;
  if (!Array.isArray(req.body.items) || !req.body.items.length || req.body.items.length > 500) fail(400, 'Import must contain between 1 and 500 products');
  const items = req.body.items.map(item);
  const fields = req.body.fields === undefined ? UPDATABLE : req.body.fields;
  if (!Array.isArray(fields) || fields.some(field => !UPDATABLE.includes(field))) fail(400, `fields must be a subset of ${UPDATABLE.join(', ')}`);
  const result = await once(InventoryImport, req, async (session, key) => {
    await activeShop(store, session);
    let created = 0;
    let updated = 0;
    for (const entry of items) {
      const product = await Product.findOne({ store, nameKey: entry.productName.toLowerCase() }).session(session);
      if (!product) {
        const createdProduct = new Product({ productName: entry.productName, nameKey: entry.productName.toLowerCase(), quantityInStock: entry.quantityInStock ?? 0, unitCost: entry.unitCost ?? 0, sellingPriceUSD: entry.sellingPriceUSD ?? 0, category: entry.category ?? '', store });
        await createdProduct.save({ session });
        await StockMovement.create([{ type: 'opening', product: createdProduct._id, store, quantity: createdProduct.quantityInStock, before: 0, after: createdProduct.quantityInStock, actor: req.user._id, reason: 'Excel inventory import' }], { session });
        created++;
        continue;
      }
      const before = {};
      for (const field of fields) {
        if (entry[field] === undefined || field === 'quantityInStock') continue;
        before[field] = product[field];
        product[field] = entry[field];
      }
      if (fields.includes('quantityInStock') && entry.quantityInStock !== undefined && entry.quantityInStock !== product.quantityInStock) {
        const previous = product.quantityInStock;
        const delta = entry.quantityInStock - previous;
        product.quantityInStock = entry.quantityInStock;
        await StockMovement.create([{ type: delta > 0 ? 'restock' : 'adjustment', product: product._id, store, quantity: delta, before: previous, after: entry.quantityInStock, actor: req.user._id, reason: 'Excel inventory import' }], { session });
        before.quantityInStock = previous;
      }
      if (!Object.keys(before).length) continue;
      await product.save({ session });
      await audit(req, session, 'product.update', 'Product', product, { before, after: Object.fromEntries(Object.keys(before).map(field => [field, product[field]])), source: 'Excel inventory import' });
      updated++;
    }
    const [record] = await InventoryImport.create([{ ...key, store, count: items.length, created, updated }], { session });
    await audit(req, session, 'inventory.import', 'InventoryImport', record, { count: items.length, created, updated });
    return record;
  });
  res.status(201).json(result);
};
module.exports = { preview, commit, parseRows };
