const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const app = express();
app.disable('x-powered-by');
const origins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:3000').split(',').map(value => value.trim());
app.use(cors({ origin: (origin, callback) => callback(null, !origin || origins.includes(origin)) }));
app.use(express.json({ limit: '4mb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', 'no-store');
  if (req.body === undefined) req.body = {};
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'Expected a JSON object' });
  next();
});
app.get('/api/health', (req, res) => res.status(mongoose.connection.readyState === 1 ? 200 : 503).json({ status: mongoose.connection.readyState === 1 ? 'ok' : 'unavailable' }));
for (const [path, routes] of Object.entries({ products: 'product', transactions: 'transaction', users: 'user', shops: 'shop', credits: 'credit', expenses: 'expense', returns: 'return', transfers: 'transfer', records: 'records', settings: 'settings' })) app.use(`/api/${path}`, require(`./routes/${routes}Routes`));
app.use('/api/sync', require('./routes/syncRoutes'));
app.use((req, res) => res.status(404).json({ error: 'API endpoint not found' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  let status = error.status || 500;
  let message = error.message;
  if (error.code === 11000) { status = 409; message = 'A record with these unique fields already exists'; }
  if (['ValidationError', 'CastError'].includes(error.name)) { status = 400; message = 'Invalid field values'; }
  if (error.name === 'VersionError') { status = 409; message = 'Record changed concurrently. Retry the operation.'; }
  if (error.name === 'MulterError') { status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400; message = 'Invalid upload or upload limit exceeded'; }
  if (status >= 500) message = 'Internal server error';
  res.status(status).json({ error: message });
});
module.exports = app;
