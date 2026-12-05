const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  nameKey: { type: String, required: true, unique: true },
  type: { type: String, enum: ['warehouse', 'shop'], default: 'shop' },
  allowDiscounts: { type: Boolean, default: false },
  dualCurrency: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
  receiptSeq: { type: Number, default: 0 },
  operationVersion: { type: Number, default: 0, select: false }
}, { timestamps: true });
module.exports = mongoose.model('Shop', schema);
