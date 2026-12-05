const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Shop = require('../models/Shop');
const { fail, text, id, pick, list } = require('../utils/validation');
const { atomic, audit } = require('../utils/operations');
const loginStores = async (req, res) => res.json(await list(Shop, { active: true }, req.query, '_id name'));
const loginUsers = async (req, res) => {
  const store = req.query.store;
  if (store === 'admin') return res.json(await list(User, { active: true, role: 'admin' }, req.query, '_id username'));
  const shop = await Shop.findOne({ _id: id(store, 'store'), active: true });
  if (!shop) fail(404, 'Active store not found');
  res.json(await list(User, { active: true, $or: [{ role: 'admin' }, { shops: shop._id }] }, req.query, '_id username'));
};
const loginUser = async (req, res) => {
  const username = text(req.body.username, 'username', 80).toLowerCase();
  const password = text(req.body.password, 'password', 128);
  const user = await User.findOne({ username, active: true }).select('+password +salt +tokenVersion');
  if (!user || !await user.comparePassword(password)) fail(401, 'Invalid username or password');
  if (req.body.store !== undefined) {
    if (req.body.store === 'admin') {
      if (user.role !== 'admin') fail(401, 'Invalid username or password');
    } else {
      const store = id(req.body.store, 'store');
      const shop = await Shop.findOne({ _id: store, active: true });
      if (!shop || (user.role !== 'admin' && !user.shops.some(shop => String(shop) === store))) fail(401, 'Invalid username or password');
    }
  }
  const token = jwt.sign({ id: String(user._id), version: user.tokenVersion }, process.env.JWT_SECRET, { expiresIn: '8h', algorithm: 'HS256', issuer: 'media7', audience: 'media7-api' });
  res.json({ token, user });
};
const userFields = async body => {
  const data = pick(body, ['username', 'password', 'shops', 'accessibleModules', 'recordMetrics', 'active']);
  if (data.username !== undefined) data.username = text(data.username, 'username', 80).toLowerCase();
  if (data.password !== undefined) data.password = text(data.password, 'password', 128);
  if (data.active !== undefined && typeof data.active !== 'boolean') fail(400, 'active must be boolean');
  if (data.accessibleModules !== undefined && (!Array.isArray(data.accessibleModules) || data.accessibleModules.some(module => !User.modules.includes(module)))) fail(400, 'Invalid accessibleModules');
  if (data.recordMetrics !== undefined) {
    const { metricKeys } = require('../utils/recordMetrics');
    if (!Array.isArray(data.recordMetrics) || data.recordMetrics.length > metricKeys.length || data.recordMetrics.some(key => !metricKeys.includes(key))) fail(400, 'Invalid recordMetrics');
    data.recordMetrics = [...new Set(data.recordMetrics)];
  }
  if (data.shops !== undefined) {
    if (!Array.isArray(data.shops) || data.shops.length > 100) fail(400, 'Invalid shops');
    data.shops = [...new Set(data.shops.map(shop => id(shop, 'shop')))];
    if (await Shop.countDocuments({ _id: { $in: data.shops }, active: true }) !== data.shops.length) fail(400, 'All assigned shops must exist and be active');
  }
  return data;
};
const createUser = async (req, res) => {
  const data = await userFields(req.body);
  if (!data.password || !data.username) fail(400, 'username and password are required');
  const user = await atomic(async session => {
    const user = new User({ ...data, role: 'cashier' });
    await user.save({ session });
    await audit(req, session, 'user.create', 'User', user, { shops: user.shops, accessibleModules: user.accessibleModules, recordMetrics: user.recordMetrics });
    return user;
  });
  res.status(201).json(user);
};
const updateUser = async (req, res) => {
  const data = await userFields(req.body);
  const user = await atomic(async session => {
    const user = await User.findById(id(req.params.id)).select('+tokenVersion').session(session);
    if (!user) fail(404, 'User not found');
    if (user.role === 'admin') fail(400, 'Use the offline admin command for admin account changes');
    Object.assign(user, data);
    user.tokenVersion += 1;
    await user.save({ session });
    await audit(req, session, 'user.update', 'User', user, { fields: Object.keys(data) });
    return user;
  });
  res.json(user);
};
const getUsers = async (req, res) => res.json(await list(User, {}, req.query));
const me = async (req, res) => res.json(req.user);
const logout = async (req, res) => { await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } }); res.json({ message: 'All sessions revoked' }); };
module.exports = { loginStores, loginUsers, loginUser, createUser, updateUser, getUsers, me, logout };
