const readExcel = require('read-excel-file/node');
const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
const InventoryImport = require('../models/InventoryImport');
const { scope, activeShop, once, audit } = require('../utils/operations');
const { fail, text, number, money } = require('../utils/validation');
const parseRows = rows => {
  const header = rows[0]?.map(value => String(value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')) || [];
  const columns = ['MODELS', 'QTY', 'U PRICE'].map(name => header.indexOf(name));
  if (columns.some(index => index < 0)) fail(400, 'Expected MODELS, QTY and U PRICE headers in the first row');
  const products = [];
  for (let index = 1; index < rows.length; index++) {
    const row = rows[index];
    const [name, qty, cost] = columns.map(column => row[column]);
    if ([name, qty, cost].every(value => value == null || value === '')) continue;
    if (!name && String(qty).trim().toUpperCase() === 'TOTAL') continue;
    if (String(name).trim().toUpperCase() === 'TOTAL' && (qty == null || qty === '')) continue;
    products.push({ productName: text(name, `MODELS at row ${index + 1}`), quantityInStock: number(qty, `QTY at row ${index + 1}`, 0, true), unitCost: money(number(cost, `U PRICE at row ${index + 1}`)), sellingPriceUSD: 0 });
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
const preview = async (req, res) => {
  scope(req, req.body.store);
  const encoded = req.body.file;
  if (typeof encoded !== 'string' || encoded.length > 1400000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) fail(400, 'Choose an XLSX file up to 1 MB');
  const buffer = Buffer.from(encoded, 'base64');
  validateArchive(buffer);
  let rows;
  try { rows = (await readExcel(buffer))[0]?.data || []; }
  catch { fail(400, 'Unable to read XLSX workbook'); }
  res.json({ items: parseRows(rows) });
};
const commit = async (req, res) => {
  const store = scope(req, req.body.store).store;
  if (!Array.isArray(req.body.items) || !req.body.items.length || req.body.items.length > 500) fail(400, 'Import must contain between 1 and 500 products');
  const items = req.body.items.map(item => ({ productName: text(item?.productName, 'productName'), quantityInStock: number(item.quantityInStock, 'quantityInStock', 0, true), unitCost: money(number(item.unitCost, 'unitCost')), sellingPriceUSD: 0 }));
  const result = await once(InventoryImport, req, async (session, key) => {
    await activeShop(store, session);
    for (const item of items) {
      const product = new Product({ ...item, nameKey: item.productName.toLowerCase(), store });
      await product.save({ session });
      await StockMovement.create([{ type: 'opening', product: product._id, store, quantity: item.quantityInStock, before: 0, after: item.quantityInStock, actor: req.user._id, reason: 'Excel inventory import' }], { session });
    }
    const [record] = await InventoryImport.create([{ ...key, store, count: items.length }], { session });
    await audit(req, session, 'inventory.import', 'InventoryImport', record, { count: items.length });
    return record;
  });
  res.status(201).json(result);
};
module.exports = { preview, commit, parseRows };
