const mongoose = require('mongoose');
const crypto = require('node:crypto');
const Shop = require('../models/Shop');
const Settings = require('../models/Settings');
const AuditLog = require('../models/AuditLog');
const { fail, id, text } = require('./validation');

const offlineSession = require('./offlineSession');
const atomic = work => offlineSession.getStore() ? work(offlineSession.getStore()) : mongoose.connection.transaction(work);
const audit = async (req, session, action, entity, document, details) => {
  await AuditLog.create([{ actor: req.user._id, action, entity, entityId: String(document._id), store: document.store, details }], { session });
};
const scope = (req, store, required = true) => {
  if (!store) {
    if (required) fail(400, 'store is required');
    return req.user.role === 'admin' ? {} : { store: { $in: req.user.shops } };
  }
  id(store, 'store');
  if (req.user.role !== 'admin' && !req.user.shops.some(shop => String(shop) === store)) fail(403, 'Shop access denied');
  return { store };
};
const activeShop = async (store, session) => {
  const shop = await Shop.findOneAndUpdate({ _id: store, active: true }, { $inc: { operationVersion: 1 } }, { new: true, session });
  if (!shop) fail(400, 'Shop is inactive or does not exist');
  return shop;
};
const rate = async session => {
  const settings = await Settings.findById('company').session(session);
  if (!settings?.usdToLRD) fail(409, 'Admin must configure the USD to LRD exchange rate first');
  return settings.usdToLRD;
};
const identity = req => {
  const idempotencyKey = text(req.get('Idempotency-Key'), 'Idempotency-Key', 100);
  const requestHash = crypto.createHash('sha256').update(JSON.stringify({ path: req.originalUrl, body: req.body })).digest('hex');
  return { actor: req.user._id, idempotencyKey, requestHash };
};
const once = async (Model, req, work) => {
  const key = identity(req);
  const lookup = { actor: key.actor, idempotencyKey: key.idempotencyKey };
  const check = document => {
    if (document.requestHash !== key.requestHash) fail(409, 'Idempotency-Key already used for a different request');
    return document;
  };
  const existing = await Model.findOne(lookup);
  if (existing) return check(existing);
  try {
    return await atomic(async session => {
      const previous = await Model.findOne(lookup).session(session);
      return previous ? check(previous) : work(session, key);
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const previous = await Model.findOne(lookup);
    if (!previous) throw error;
    return check(previous);
  }
};
module.exports = { atomic, audit, scope, activeShop, rate, once };
