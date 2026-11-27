require('dotenv').config({ path: require('node:path').join(__dirname, '.env'), quiet: true });
const mongoose = require('mongoose');
const User = require('./models/User');
const main = async () => {
  if (!process.env.MONGODB_URI || !process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) throw new Error('Set MONGODB_URI, ADMIN_USERNAME, and ADMIN_PASSWORD in your environment');
  await mongoose.connect(process.env.MONGODB_URI);
  await User.init();
  const username = process.env.ADMIN_USERNAME.trim().toLowerCase();
  if (await User.exists({ username })) throw new Error('Username already exists; no account was modified');
  const user = new User({ username, password: process.env.ADMIN_PASSWORD, role: 'admin', accessibleModules: User.modules });
  await user.save();
  console.log('Admin created successfully. Remove ADMIN_PASSWORD from your environment after setup.');
};
main().catch(error => { console.error(error.name === 'MongoServerError' ? 'Admin creation failed' : error.message); process.exitCode = 1; }).finally(() => mongoose.disconnect());
