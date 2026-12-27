import { randomBytes } from 'node:crypto';
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
const path = '.env';
const original = existsSync(path) ? readFileSync(path, 'utf8') : '';
let text = original;
function append(name, value) {
  if (text && !text.endsWith('\n')) text += '\n';
  text += name + '=' + value + '\n';
}
for (const name of [
  'POSTGRES_PASSWORD',
  'API_DB_PASSWORD',
  'SCHEDULER_DB_PASSWORD',
  'WORKER_DB_PASSWORD',
  'REDIS_PASSWORD',
  'PUBLISHER_DB_PASSWORD',
  'CONSUMER_DB_PASSWORD',
]) {
  const matches = [
    ...text.matchAll(new RegExp('^[ \\t]*(?:export[ \\t]+)?' + name + '[ \\t]*=(.*)$', 'gm')),
  ];
  if (matches.length === 0) {
    append(name, randomBytes(32).toString('hex'));
    continue;
  }
  if (matches.length > 1) throw new Error('Remove duplicate entries for ' + name + ' in .env');
  const [line, raw] = matches[0];
  const value = raw.trim();
  if (value === '' || value === 'replace_with_64_hex_characters') {
    text = text.replace(line, name + '=' + randomBytes(32).toString('hex'));
  } else if (!/^(["']?)[a-f0-9]{64}\1(?:[ \t]+#.*)?$/.test(value)) {
    throw new Error(
      name + ' must contain 64 lowercase hex characters. Existing .env was left unchanged.',
    );
  }
}
if (!/^[ \t]*(?:export[ \t]+)?HTTP_PORT[ \t]*=/m.test(text)) append('HTTP_PORT', '3000');
if (text !== original) writeFileSync(path, text, { mode: 0o600 });
console.log(
  'Preserved existing configuration and generated any missing independent service credentials.',
);
