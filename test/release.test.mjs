import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './helpers.mjs';

const read = name => readFileSync(join(root, name), 'utf8');

test('the version is the same in package.json, the lockfile and the changelog', () => {
  const { version } = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
  assert.match(read('CHANGELOG.md'), new RegExp(`^## ${version.replaceAll('.', '\\.')} \\(\\d{4}-\\d{2}-\\d{2}\\)$`, 'm'));
});

test('every file the README points at exists', () => {
  const targets = [...read('README.md').matchAll(/(?:\]\(|(?:href|src)=")(?!https?:|#)([^)"]+)/g)].map(match => match[1]);
  assert.ok(targets.length > 10);
  for (const target of targets) assert.ok(existsSync(join(root, target)), target);
});
