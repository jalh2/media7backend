require('dotenv').config({ path: require('node:path').join(__dirname, '.env'), quiet: true });
const mongoose = require('mongoose');
const app = require('./app');
const start = async () => {
  if (!process.env.MONGODB_URI || !process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('Set MONGODB_URI and a JWT_SECRET of at least 32 characters');
  await mongoose.connect(process.env.MONGODB_URI);
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== 'isdbgrid') throw new Error('MongoDB must be a replica set or sharded cluster for atomic inventory operations');
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  const server = app.listen(process.env.PORT || 5000, () => console.log(`Media 7 Plus Liberia API listening on port ${process.env.PORT || 5000}`));
  const shutdown = () => {
    server.close(async () => { await mongoose.disconnect(); process.exit(0); });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
};
if (require.main === module) start().catch(async () => {
  console.error('Startup failed. Check MongoDB replica-set connectivity, configuration, and index permissions. MONGODB_URI and a JWT_SECRET of at least 32 characters are required.');
  await mongoose.disconnect();
  process.exitCode = 1;
});
module.exports = { start };
