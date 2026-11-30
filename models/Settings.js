const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  _id: { type: String, default: 'company' },
  companyName: { type: String, default: 'Media 7 Plus Liberia' },
  categories: { type: [String], default: [] },
  logo: { type: String, default: null, select: false },
  displayCurrency: { type: String, enum: ['USD', 'LRD'], default: 'USD' },
  usdToLRD: { type: Number, default: null, min: 0.000001, max: 1e9 },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });
module.exports = mongoose.model('Settings', schema);
