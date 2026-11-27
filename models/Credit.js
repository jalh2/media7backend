const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  store: { type: mongoose.Schema.Types.ObjectId, ref: 'Shop', required: true },
  transactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Transaction', required: true, unique: true },
  customerName: { type: String, required: true },
  customerPhone: { type: String, default: '' },
  totalUSD: { type: Number, required: true, min: 0 },
  paidUSD: { type: Number, default: 0, min: 0 },
  returnedUSD: { type: Number, default: 0, min: 0 },
  balanceUSD: { type: Number, required: true, min: 0 },
  status: { type: String, enum: ['pending', 'paid'], default: 'pending' },
  dueDate: Date
}, { timestamps: true, optimisticConcurrency: true });
schema.index({ store: 1, status: 1, _id: -1 });
module.exports = mongoose.model('Credit', schema);
