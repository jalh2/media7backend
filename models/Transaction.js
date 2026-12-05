const mongoose = require('mongoose');
const ref = model => ({ type: mongoose.Schema.Types.ObjectId, ref: model });
const schema = new mongoose.Schema({
  offlineCreatedAt: Date,
  offlineReference: { type: String, maxlength: 100 },
  type: { type: String, enum: ['sale', 'return', 'credit_payment'], required: true },
  store: { ...ref('Shop'), required: true },
  actor: { ...ref('User'), required: true },
  receiptNumber: { type: Number, min: 1 },
  currencyVersion: Number,
  dualCurrency: Boolean,
  pricingCurrency: { type: String, enum: ['USD', 'LRD'] },
  subtotalLRD: Number,
  discountLRD: Number,
  deliveryFeeLRD: Number,
  profitLRD: Number,
  changeUSD: { type: Number, min: 0 },
  changeLRD: { type: Number, min: 0 },
  productsSold: [{
    product: { ...ref('Product') },
    productName: { type: String, required: true },
    itemID: { type: String, default: '' },
    external: { type: Boolean, default: false },
    quantity: { type: Number, min: 1, required: true },
    priceAtSaleUSD: { type: Number, min: 0, required: true },
    priceAtSaleLRD: { type: Number, min: 0 },
    unitCostLRD: { type: Number, min: 0 },
    costLineUSD: { type: Number, min: 0 },
    costLineLRD: { type: Number, min: 0 },
    netUnitLRD: { type: Number, min: 0 },
    netLineLRD: { type: Number, min: 0 },
    unitCostUSD: { type: Number, min: 0, default: 0 },
    netUnitUSD: { type: Number, min: 0, required: true },
    netLineUSD: { type: Number, min: 0, required: true },
    returnedQuantity: { type: Number, default: 0, min: 0 }
  }],
  subtotalUSD: { type: Number, default: 0 },
  discountUSD: { type: Number, default: 0 },
  deliveryFeeUSD: { type: Number, default: 0, min: 0 },
  profitUSD: { type: Number, default: 0 },
  totalUSD: { type: Number, required: true, min: 0 },
  totalLRD: { type: Number, required: true, min: 0 },
  exchangeRate: { type: Number, required: true, min: 0.000001 },
  currency: { type: String, enum: ['USD', 'LRD', 'BOTH'], required: true },
  paymentMethod: { type: String, enum: ['Cash', 'POS', 'Mobile Money'], default: 'Cash' },
  amountReceivedUSD: { type: Number, default: 0 },
  amountReceivedLRD: { type: Number, default: 0 },
  change: { type: Number, default: 0 },
  changeCurrency: { type: String, enum: ['USD', 'LRD', 'BOTH'], default: 'USD' },
  customerName: String,
  originalTransaction: ref('Transaction'),
  credit: { type: mongoose.Schema.Types.ObjectId },
  returnReason: String,
  refundUSD: { type: Number, default: 0, min: 0 },
  creditAdjustmentUSD: { type: Number, default: 0, min: 0 },
  returnedUSD: { type: Number, default: 0 },
  idempotencyKey: { type: String, required: true, maxlength: 100 },
  requestHash: { type: String, required: true }
}, { timestamps: true, optimisticConcurrency: true });
schema.index({ actor: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ store: 1, type: 1, _id: -1 });
schema.index({ store: 1, receiptNumber: 1 }, { unique: true, partialFilterExpression: { receiptNumber: { $type: 'number' } } });
schema.index({ offlineReference: 1 }, { unique: true, sparse: true });
schema.index({ idempotencyKey: 1, store: 1 });
module.exports = mongoose.model('Transaction', schema);
