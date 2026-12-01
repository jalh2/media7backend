const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  idempotencyKey: { type: String, required: true },
  requestHash: { type: String, required: true },
  store: { type: mongoose.Schema.Types.ObjectId, ref: 'Shop', required: true },
  count: { type: Number, required: true },
  created: { type: Number, default: 0 },
  updated: { type: Number, default: 0 }
}, { timestamps: true });
schema.index({ actor: 1, idempotencyKey: 1 }, { unique: true });
module.exports = mongoose.model('InventoryImport', schema);
