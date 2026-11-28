require('dotenv').config({ path: require('node:path').join(__dirname, '.env'), quiet: true });
const mongoose = require('mongoose');
const readline = require('node:readline/promises');
const User = require('./models/User');
const resetDatabase = async (username, password, confirmation) => {
  if (confirmation !== 'WIPE ALL DATA EXCEPT ADMINS') throw new Error('Confirmation did not match; nothing was deleted');
  const admin = await User.findOne({ username: username.trim().toLowerCase(), role: 'admin', active: true }).select('+password +salt');
  if (!admin || !await admin.comparePassword(password)) throw new Error('Active admin credentials required');
  const collections = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray();
  await mongoose.connection.transaction(async session => {
    for (const { name } of collections) {
      if (name.startsWith('system.')) continue;
      await mongoose.connection.db.collection(name).deleteMany(name === User.collection.name ? { role: { $ne: 'admin' } } : {}, { session });
    }
    await User.updateMany({ role: 'admin' }, { $set: { shops: [] }, $inc: { tokenVersion: 1 } }, { session });
  });
};
const main = async () => {
  if (!process.env.MONGODB_URI || !process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) throw new Error('Set MONGODB_URI, ADMIN_USERNAME and ADMIN_PASSWORD for an existing admin');
  const input = readline.createInterface({ input: process.stdin, output: process.stdout });
  let confirmation;
  try {
    console.log('STOP the API and all database writers first. Back up the database. This permanently deletes ALL data except admin accounts, including shops, settings, history and offline registrations. All admin sessions will be revoked.');
    confirmation = await input.question('Type WIPE ALL DATA EXCEPT ADMINS to proceed: ');
  } finally { input.close(); }
  if (confirmation !== 'WIPE ALL DATA EXCEPT ADMINS') throw new Error('Cancelled; nothing was deleted');
  await mongoose.connect(process.env.MONGODB_URI);
  await resetDatabase(process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD, confirmation);
  console.log('Reset complete. Admin accounts preserved. Remove ADMIN_PASSWORD from your environment and sign in again. Offline PCs must be re-enrolled with fresh local data.');
};
if (require.main === module) main().catch(() => { console.error('Reset failed or cancelled. Check confirmation, admin credentials and replica-set connectivity.'); process.exitCode = 1; }).finally(() => mongoose.disconnect());
module.exports = { resetDatabase };
