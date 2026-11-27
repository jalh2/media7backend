const multer = require('multer');
const { fail } = require('../utils/validation');
const validateImage = (buffer, mime) => {
  const png = buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  const webp = buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
  if (!((mime === 'image/png' && png) || (mime === 'image/jpeg' && jpeg) || (mime === 'image/webp' && webp))) fail(400, 'Image must be PNG, JPEG, or WebP');
  if (buffer.length > 2 * 1024 * 1024) fail(413, 'Image must be at most 2 MB');
  return `data:${mime};base64,${buffer.toString('base64')}`;
};
const image = (file, value) => {
  if (file) return validateImage(file.buffer, file.mimetype);
  if (value === null) return null;
  if (value === undefined) return undefined;
  if (typeof value !== 'string') fail(400, 'Invalid image');
  const match = value.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) fail(400, 'Expected a base64 image data URL');
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.toString('base64') !== match[2]) fail(400, 'Invalid base64 image');
  return validateImage(buffer, match[1]);
};
const parser = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 20, fieldSize: 3 * 1024 * 1024 } });
const upload = { single: field => (req, res, next) => parser.single(field)(req, res, error => {
  if (error) return next(error);
  if (req.is('multipart/form-data')) {
    for (const key of ['sellingPriceUSD', 'unitCost', 'restockLevel', 'quantityInStock', 'usdToLRD']) {
      if (req.body[key] !== undefined && typeof req.body[key] === 'string' && req.body[key].trim()) req.body[key] = Number(req.body[key]);
    }
    if (req.body.active === 'true') req.body.active = true;
    if (req.body.active === 'false') req.body.active = false;
  }
  next();
}) };
module.exports = { upload, image };
