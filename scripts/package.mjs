import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const cli = require.resolve('electron-builder/out/cli/cli.js');
const stage = await mkdtemp(join(tmpdir(), 'folio-package-'));
const destination = resolve('dist');
const artifact = 'Folio-x64.exe';
const partial = join(destination, `.${artifact}.${process.pid}.tmp`);

try {
  const script = join(stage, 'folio-portable.nsi');
  const template = await readFile(new URL('portable.nsi', import.meta.url), 'utf8');
  await writeFile(script, `!define FOLIO_BUILD_ID "${randomUUID()}"\n${template}`, 'utf8');

  const result = spawnSync(process.execPath, [
    cli, '--win', 'nsis', '--x64', '--publish', 'never',
    ...process.argv.slice(2), `--config.directories.output=${stage}`, `--config.nsis.script=${script}`
  ], { stdio: 'inherit' });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`electron-builder exited with ${result.signal ?? result.status}`);
  }

  await mkdir(destination, { recursive: true });
  await copyFile(join(stage, artifact), partial);
  await rename(partial, join(destination, artifact));
} finally {
  await rm(partial, { force: true });
  await rm(stage, { recursive: true, force: true });
}
