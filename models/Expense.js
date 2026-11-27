const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  offlineCreatedAt: Date,
  store: { type: mongoose.Schema.Types.ObjectId, ref: 'Shop', required: true },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  category: { type: String, default: '' },
  description: { type: String, default: '' },
  originalCurrency: { type: String, enum: ['USD', 'LRD'], required: true },
  amountUSD: { type: Number, required: true, min: 0 },
  amountLRD: { type: Number, required: true, min: 0 },
  exchangeRate: { type: Number, required: true },
  date: { type: Date, default: Date.now },
  idempotencyKey: { type: String, required: true },
  requestHash: { type: String, required: true }
}, { timestamps: true });
schema.index({ store: 1, _id: -1 });
schema.index({ actor: 1, idempotencyKey: 1 }, { unique: true });
module.exports = mongoose.model('Expense', schema);
