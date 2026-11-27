const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  action: { type: String, required: true },
  entity: { type: String, required: true },
  entityId: { type: String, required: true },
  store: { type: mongoose.Schema.Types.ObjectId, ref: 'Shop' },
  details: mongoose.Schema.Types.Mixed
}, { timestamps: true });
schema.index({ store: 1, _id: -1 });
module.exports = mongoose.model('AuditLog', schema);
