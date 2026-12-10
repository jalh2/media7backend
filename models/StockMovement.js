const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  offlineCreatedAt: Date,
  type: { type: String, enum: ['opening', 'restock', 'adjustment', 'sale', 'return', 'transfer'], required: true },
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  store: { type: mongoose.Schema.Types.ObjectId, ref: 'Shop', required: true },
  destinationStore: { type: mongoose.Schema.Types.ObjectId, ref: 'Shop' },
  destinationProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  quantity: { type: Number, required: true },
  before: { type: Number, required: true },
  after: { type: Number, required: true },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  transaction: { type: mongoose.Schema.Types.ObjectId, ref: 'Transaction' },
  reason: { type: String, default: '' },
  idempotencyKey: String,
  batchKey: String,
  requestHash: String
}, { timestamps: true });
schema.index({ store: 1, _id: -1 });
schema.index({ destinationStore: 1, _id: -1 });
schema.index({ actor: 1, batchKey: 1 });
schema.index({ actor: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
module.exports = mongoose.model('StockMovement', schema);
