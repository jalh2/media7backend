const buckets = new Map();
const timer = setInterval(() => { const now = Date.now(); for (const [key, bucket] of buckets) if (bucket.until < now) buckets.delete(key); }, 60000);
timer.unref();
module.exports = (req, res, next) => {
  const now = Date.now();
  let bucket = buckets.get(req.ip);
  if (!bucket || bucket.until < now) { bucket = { count: 0, until: now + 60000 }; buckets.set(req.ip, bucket); }
  if (++bucket.count > 60) return res.status(429).json({ error: 'Too many login directory requests. Try again in one minute.' });
  next();
};
