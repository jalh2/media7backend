const mongoose = require('mongoose');

const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
const text = (value, field, max = Infinity) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, `Invalid ${field}`);
  return value.trim();
};
const optionalText = (value, field) => {
  if (value == null) return '';
  if (typeof value !== 'string') fail(400, `Invalid ${field}`);
  return value.trim();
};
const number = (value, field, min = 0, integer = false) => {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || Math.abs(value) > 1e9 || (integer && !Number.isSafeInteger(value))) fail(400, `Invalid ${field}`);
  return value;
};
const id = (value, field = 'id') => {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) fail(400, `Invalid ${field}`);
  return value;
};
const money = value => Math.round((value + Number.EPSILON) * 100) / 100;
const pick = (body, keys) => Object.fromEntries(keys.filter(key => body[key] !== undefined).map(key => [key, body[key]]));
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const page = query => {
  const limit = query.limit === undefined ? 30 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail(400, 'limit must be between 1 and 100');
  const filter = query.cursor ? { _id: { $lt: new mongoose.Types.ObjectId(id(query.cursor, 'cursor')) } } : {};
  return { limit, filter };
};
const dateRange = query => {
  const bounds = {};
  for (const [key, operator] of [['from', '$gte'], ['to', '$lt']]) {
    if (query[key] === undefined) continue;
    if (typeof query[key] !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(query[key]) || !Number.isFinite(Date.parse(query[key]))) fail(400, 'Invalid date range');
    bounds[operator] = new Date(query[key]);
  }
  if (bounds.$gte && bounds.$lt && bounds.$gte >= bounds.$lt) fail(400, 'Invalid date range');
  return Object.keys(bounds).length ? { $expr: { $and: Object.entries(bounds).map(([operator, date]) => ({ [operator]: [{ $ifNull: ['$offlineCreatedAt', '$createdAt'] }, date] })) } } : {};
};
const list = async (Model, filter, query, select = '') => {
  const { limit, filter: cursor } = page(query);
  const items = await Model.find({ $and: [filter, cursor, dateRange(query)] }).sort({ _id: -1 }).limit(limit + 1).select(select).lean();
  const hasMore = items.length > limit;
  if (hasMore) items.pop();
  return { items, pagination: { limit, hasMore, nextCursor: hasMore ? String(items.at(-1)._id) : null } };
};
module.exports = { fail, text, optionalText, number, id, money, pick, escapeRegex, page, list, dateRange };
