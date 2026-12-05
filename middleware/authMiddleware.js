const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { fail } = require('../utils/validation');
const protect = async (req, res, next) => {
  const token = req.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) fail(401, 'Authentication required');
  let decoded;
  try { decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'media7', audience: 'media7-api' }); }
  catch { fail(401, 'Invalid or expired token'); }
  const user = await User.findById(decoded.id).select('+tokenVersion');
  if (!user?.active || user.tokenVersion !== decoded.version) fail(401, 'Session is no longer valid');
  req.user = user;
  next();
};
const admin = (req, res, next) => { if (req.user.role !== 'admin') fail(403, 'Admin access required'); next(); };
const access = (...modules) => (req, res, next) => {
  if (req.user.role !== 'admin' && !modules.some(module => req.user.accessibleModules.includes(module))) fail(403, 'Module access denied');
  next();
};
const recordsAccess = tab => (req, res, next) => {
  const granted = req.user.accessibleModules;
  const permitted = granted.includes(`records:${tab}`) || (tab !== 'audit' && granted.includes('records'));
  if (req.user.role !== 'admin' && !permitted) fail(403, 'Module access denied');
  next();
};
module.exports = { protect, admin, access, recordsAccess };
