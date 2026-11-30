const Settings = require('../models/Settings');
const { atomic, audit } = require('../utils/operations');
const { pick, text, number, fail } = require('../utils/validation');
const { image } = require('../middleware/upload');
const getSettings = async (req, res) => res.json(await Settings.findById('company') || { companyName: 'Media 7 Plus Liberia', displayCurrency: 'USD', usdToLRD: null, categories: [] });
const getLogo = async (req, res) => res.json({ logo: (await Settings.findById('company').select('+logo'))?.logo || null });
const updateSettings = async (req, res) => {
  const data = pick(req.body, ['companyName', 'displayCurrency', 'usdToLRD']);
  if (data.companyName !== undefined) data.companyName = text(data.companyName, 'companyName');
  if (data.usdToLRD !== undefined) data.usdToLRD = number(data.usdToLRD, 'usdToLRD', 0.000001);
  const logo = image(req.file, req.body.logo);
  if (logo !== undefined) data.logo = logo;
  const settings = await atomic(async session => {
    const settings = await Settings.findByIdAndUpdate('company', { $set: { ...data, updatedBy: req.user._id } }, { new: true, upsert: true, runValidators: true, session });
    await audit(req, session, 'settings.update', 'Settings', settings, { ...pick(data, ['companyName', 'displayCurrency', 'usdToLRD']), logoChanged: logo !== undefined });
    return settings;
  });
  res.json(settings);
};
const addCategories = async (req, res) => {
  const input = req.body.categories;
  if (!Array.isArray(input) || !input.length || input.length > 500 || input.some(value => typeof value !== 'string')) fail(400, 'Provide 1 to 500 category names');
  const names = input.map(value => value.trim()).filter(Boolean);
  if (!names.length) fail(400, 'Provide at least one category name');
  const categories = await atomic(async session => {
    const current = await Settings.findById('company').session(session);
    const merged = [...(current?.categories || [])];
    const seen = new Set(merged.map(value => value.toLowerCase()));
    const added = [];
    for (const name of names) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key); merged.push(name); added.push(name);
    }
    if (merged.length > 500) fail(400, 'The category list supports up to 500 names');
    if (!added.length) return merged;
    const settings = await Settings.findByIdAndUpdate('company', { $set: { categories: merged, updatedBy: req.user._id } }, { new: true, upsert: true, runValidators: true, session });
    await audit(req, session, 'settings.categories.add', 'Settings', settings, { added });
    return settings.categories;
  });
  res.json({ categories });
};
module.exports = { getSettings, getLogo, updateSettings, addCategories };
