const mongoose = require('mongoose');
const { money } = require('../utils/validation');
const schema = new mongoose.Schema({
  itemID: { type: String, required: true, trim: true, default: () => require('node:crypto').randomUUID() },
  productName: { type: String, required: true, trim: true },
  nameKey: { type: String, required: true },
  category: { type: String, default: '', trim: true },
  sellingPriceUSD: { type: Number, required: true, min: 0, max: 1e9 },
  unitCost: { type: Number, default: 0, min: 0, max: 1e9 },
  sellingPriceLRD: { type: Number, min: 0, max: 1e9 },
  unitCostLRD: { type: Number, min: 0, max: 1e9 },
  quantityInStock: { type: Number, default: 0, min: 0, max: 1e9, validate: Number.isSafeInteger },
  restockLevel: { type: Number, default: 0, min: 0, max: 1e9, validate: Number.isSafeInteger },
  store: { type: mongoose.Schema.Types.ObjectId, ref: 'Shop', required: true },
  barcode: { type: String, trim: true },
  image: { type: String, select: false },
  active: { type: Boolean, default: true }
}, { timestamps: true, optimisticConcurrency: true, toJSON: { virtuals: true } });
schema.index({ store: 1, itemID: 1 }, { unique: true });
schema.index({ store: 1, barcode: 1 }, { unique: true, partialFilterExpression: { barcode: { $type: 'string' } } });
schema.index({ store: 1, nameKey: 1 });
schema.index({ store: 1, active: 1, _id: -1 });
schema.virtual('totalUSD').get(function () { return money(this.quantityInStock * this.sellingPriceUSD); });
module.exports = mongoose.model('Product', schema);
