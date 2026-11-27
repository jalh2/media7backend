const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dotenv = require('dotenv');

const generate = (envPath = path.join(__dirname, '..', '.env')) => {
  const source = fs.readFileSync(envPath, 'utf8');
  if (dotenv.parse(source).JWT_SECRET?.trim()) return false;
  const secret = crypto.randomBytes(48).toString('hex');
  const line = `JWT_SECRET=${secret}`;
  const updated = /^\s*(?:export\s+)?JWT_SECRET\s*=.*$/m.test(source)
    ? source.replace(/^[\t ]*(?:export[\t ]+)?JWT_SECRET[\t ]*=.*$/gm, line)
    : `${source}${source.endsWith('\n') ? '' : '\n'}${line}\n`;
  fs.writeFileSync(envPath, updated, { mode: 0o600 });
  return true;
};
if (require.main === module) {
  try { console.log(generate() ? 'JWT secret generated and saved. Its value was not displayed.' : 'JWT secret already configured; no changes made.'); }
  catch { console.error('Unable to configure JWT secret. Check that backend/.env exists and is writable.'); process.exitCode = 1; }
}
module.exports = generate;
