// Parses every JavaScript file in the repository.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = ['src', 'fixtures', 'examples', 'scripts', 'test']
  .flatMap(folder => readdirSync(join(root, folder), { recursive: true }).map(name => join(root, folder, name)))
  .filter(name => /\.m?js$/.test(name));

const failed = files.filter(file => spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' }).status !== 0);
console.log(`${files.length - failed.length} of ${files.length} files parse`);
process.exitCode = failed.length ? 1 : 0;
