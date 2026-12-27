import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { parse } from 'dotenv';

test('setup generates independent credentials for fresh and copied configurations and preserves reruns', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'taskforge-setup-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = join(cwd, '.env');
  const setup = () =>
    spawnSync(process.execPath, [resolve('scripts/setup-env.mjs')], { cwd, encoding: 'utf8' });
  assert.equal(setup().status, 0);
  const fresh = parse(readFileSync(path));
  assert.equal(fresh.HTTP_PORT, '3000');
  const keys = Object.keys(fresh).filter((key) => key.endsWith('_PASSWORD'));
  assert.equal(new Set(keys.map((key) => fresh[key])).size, 7);

  const template = readFileSync('.env.example', 'utf8')
    .replace('replace_with_64_hex_characters', fresh.POSTGRES_PASSWORD!)
    .replace('HTTP_PORT=3000', 'HTTP_PORT=3400')
    .trimEnd();
  writeFileSync(path, template);
  assert.equal(setup().status, 0);
  const generated = readFileSync(path, 'utf8');
  const config = parse(generated);
  assert.equal(config.POSTGRES_PASSWORD, fresh.POSTGRES_PASSWORD);
  assert.equal(config.HTTP_PORT, '3400');
  for (const key of keys) assert.match(config[key]!, /^[a-f0-9]{64}$/);
  assert.equal(setup().status, 0);
  assert.equal(readFileSync(path, 'utf8'), generated);

  for (const invalid of ['API_DB_PASSWORD=malformed', generated + '\nAPI_DB_PASSWORD=']) {
    writeFileSync(path, invalid);
    const result = setup();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /API_DB_PASSWORD/);
    assert.equal(readFileSync(path, 'utf8'), invalid);
  }
});
