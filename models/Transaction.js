const mongoose = require('mongoose');
const ref = model => ({ type: mongoose.Schema.Types.ObjectId, ref: model });
const schema = new mongoose.Schema({
  offlineCreatedAt: Date,
  offlineReference: { type: String, maxlength: 100 },
  type: { type: String, enum: ['sale', 'return', 'credit_payment'], required: true },
  store: { ...ref('Shop'), required: true },
  actor: { ...ref('User'), required: true },
  productsSold: [{
    product: { ...ref('Product'), required: true },
    productName: { type: String, required: true },
    itemID: { type: String, required: true },
    quantity: { type: Number, min: 1, required: true },
    priceAtSaleUSD: { type: Number, min: 0, required: true },
    netUnitUSD: { type: Number, min: 0, required: true },
    netLineUSD: { type: Number, min: 0, required: true },
    returnedQuantity: { type: Number, default: 0, min: 0 }
  }],
  subtotalUSD: { type: Number, default: 0 },
  discountUSD: { type: Number, default: 0 },
  totalUSD: { type: Number, required: true, min: 0 },
  totalLRD: { type: Number, required: true, min: 0 },
  exchangeRate: { type: Number, required: true, min: 0.000001 },
  currency: { type: String, enum: ['USD', 'LRD', 'BOTH', 'CREDIT'], required: true },
  paymentMethod: { type: String, enum: ['Cash', 'POS', 'Mobile Money', 'Credit'], default: 'Cash' },
  amountReceivedUSD: { type: Number, default: 0 },
  amountReceivedLRD: { type: Number, default: 0 },
  change: { type: Number, default: 0 },
  changeCurrency: { type: String, enum: ['USD', 'LRD'], default: 'USD' },
  customerName: String,
  originalTransaction: ref('Transaction'),
  credit: ref('Credit'),
  returnReason: String,
  refundUSD: { type: Number, default: 0, min: 0 },
  creditAdjustmentUSD: { type: Number, default: 0, min: 0 },
  returnedUSD: { type: Number, default: 0 },
  idempotencyKey: { type: String, required: true, maxlength: 100 },
  requestHash: { type: String, required: true }
}, { timestamps: true, optimisticConcurrency: true });
schema.index({ actor: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ store: 1, type: 1, _id: -1 });
schema.index({ offlineReference: 1 }, { unique: true, sparse: true });
schema.index({ idempotencyKey: 1, store: 1 });
module.exports = mongoose.model('Transaction', schema);
