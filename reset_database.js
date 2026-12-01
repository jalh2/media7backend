require('dotenv').config({ path: require('node:path').join(__dirname, '.env'), quiet: true });
const mongoose = require('mongoose');
const readline = require('node:readline/promises');
const User = require('./models/User');
const Shop = require('./models/Shop');
const Settings = require('./models/Settings');
const OfflineIdentity = require('./models/OfflineIdentity');
const OfflineDevice = require('./models/OfflineDevice');
const PRESERVED = new Set([User, Shop, Settings, OfflineIdentity, OfflineDevice].map(model => model.collection.name));
const resetDatabase = async (username, password, confirmation) => {
  if (confirmation !== 'WIPE INVENTORY AND RECORDS') throw new Error('Confirmation did not match; nothing was deleted');
  const admin = await User.findOne({ username: username.trim().toLowerCase(), role: 'admin', active: true }).select('+password +salt');
  if (!admin || !await admin.comparePassword(password)) throw new Error('Active admin credentials required');
  const collections = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray();
  await mongoose.connection.transaction(async session => {
    for (const { name } of collections) {
      if (name.startsWith('system.') || PRESERVED.has(name)) continue;
      await mongoose.connection.db.collection(name).deleteMany({}, { session });
    }
    await User.updateMany({}, { $inc: { tokenVersion: 1 } }, { session });
  });
};
const main = async () => {
  if (!process.env.MONGODB_URI || !process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) throw new Error('Set MONGODB_URI, ADMIN_USERNAME and ADMIN_PASSWORD for an existing admin');
  const input = readline.createInterface({ input: process.stdin, output: process.stdout });
  let confirmation;
  try {
    console.log('STOP the API and all database writers first. Back up the database. This permanently deletes ALL inventory and records (products, stock movements, sales, returns, transfers, credits, expenses, imports, audit history and offline operations). Users, shops, settings and offline registrations are preserved. All user sessions will be revoked.');
    confirmation = await input.question('Type WIPE INVENTORY AND RECORDS to proceed: ');
  } finally { input.close(); }
  if (confirmation !== 'WIPE INVENTORY AND RECORDS') throw new Error('Cancelled; nothing was deleted');
  await mongoose.connect(process.env.MONGODB_URI);
  await resetDatabase(process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD, confirmation);
  console.log('Reset complete. Users, shops and settings preserved. Remove ADMIN_PASSWORD from your environment and sign in again.');
};
if (require.main === module) main().catch(() => { console.error('Reset failed or cancelled. Check confirmation, admin credentials and replica-set connectivity.'); process.exitCode = 1; }).finally(() => mongoose.disconnect());
module.exports = { resetDatabase };
