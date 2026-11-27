const mongoose = require('mongoose');
module.exports = mongoose.model('OfflineIdentity', new mongoose.Schema({
  _id: { type: String, default: 'company' },
  serverId: { type: String, required: true },
  publicKey: { type: String, required: true },
  privateKey: { type: String, required: true, select: false }
}));
