const mongoose = require('mongoose');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const modules = ['inventory', 'cashier', 'expense', 'returns', 'records', 'transfers', 'records:summary', 'records:transactions', 'records:movements', 'records:audit'];
const schema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 80 },
  password: { type: String, required: true, select: false },
  salt: { type: String, select: false },
  role: { type: String, enum: ['admin', 'cashier'], default: 'cashier' },
  shops: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Shop' }],
  accessibleModules: { type: [{ type: String, enum: modules }], default: ['cashier'] },
  recordMetrics: { type: [{ type: String, enum: require('../utils/recordMetrics').metricKeys }], default: [] },
  active: { type: Boolean, default: true },
  tokenVersion: { type: Number, default: 0, select: false }
}, { timestamps: true });
schema.pre('save', async function () {
  if (!this.isModified('password')) return;
  if (this.password.length < 5 || this.password.length > 128) throw Object.assign(new Error('Password must contain 5 to 128 characters'), { status: 400 });
  this.salt = crypto.randomBytes(16).toString('hex');
  this.password = (await scrypt(this.password, this.salt, 64)).toString('hex');
});
schema.methods.comparePassword = async function (candidate) {
  const hash = await scrypt(candidate, this.salt, 64);
  const saved = Buffer.from(this.password, 'hex');
  return saved.length === hash.length && crypto.timingSafeEqual(saved, hash);
};
schema.set('toJSON', { transform: (_, value) => { delete value.password; delete value.salt; delete value.tokenVersion; return value; } });
module.exports = mongoose.model('User', schema);
module.exports.modules = modules;
