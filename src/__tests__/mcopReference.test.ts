/** @jest-environment node */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// The service is native ESM and uses node:test. Run it with its own loader
// and an isolated fixture directory so CI tests the production entry point.
it('replays the MCOP reference corpus and passes the service checks', () => {
  const root = resolve(__dirname, '../..');
  const tmp = mkdtempSync(join(tmpdir(), 'mcop-reference-'));
  try {
    const service = 'services/mcop-reference';
    const cwd = join(tmp, service);
    mkdirSync(cwd, { recursive: true });
    for (const file of ['api', 'lib', 'prepare.mjs', 'reference-checks.mjs', 'package.json']) {
      cpSync(join(root, service, file), join(cwd, file), { recursive: true });
    }
    mkdirSync(join(tmp, 'tests/parity'), { recursive: true });
    for (const suite of ['canonicalMerkleParity', 'merkleTree']) {
      for (const kind of ['fixtures', 'golden']) {
        const file = `tests/parity/${suite}.${kind}.json`;
        copyFileSync(join(root, file), join(tmp, file));
      }
    }
    const run = (...args: string[]) =>
      execFileSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 30_000 });
    const results = run('prepare.mjs');
    expect(results).toContain('canonical 1000 passed');
    expect(results).toContain('tree 320 passed');
    const checks = run('--test', '--test-reporter=tap', 'reference-checks.mjs');
    expect(checks).toMatch(/^# pass [1-9]\d*$/m);
    expect(checks).toMatch(/^# fail 0$/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}, 65_000);
