const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  _id: String,
  secretHash: { type: String, required: true, select: false },
  active: { type: Boolean, default: true },
  actors: { type: Map, of: Number, default: {} }
}, { timestamps: true });
module.exports = mongoose.model('OfflineDevice', schema);
