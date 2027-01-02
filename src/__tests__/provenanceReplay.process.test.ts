/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Kevin John Kull (Kuonirad) and KullAILABS MCOP Framework contributors
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../..');
const nodeRequire = createRequire(__filename);

function loadEsbuild(): { buildSync: (options: Record<string, unknown>) => void } {
  // tsup depends on esbuild, and pnpm does not expose that transitive
  // dependency from packages/core. Resolve the installed copy directly.
  const pnpmDir = resolve(root, 'node_modules/.pnpm');
  const entry = readdirSync(pnpmDir).find((name) => name.startsWith('esbuild@'));
  if (!entry) throw new Error('esbuild is not installed');
  return nodeRequire(resolve(pnpmDir, entry, 'node_modules/esbuild')) as {
    buildSync: (options: Record<string, unknown>) => void;
  };
}

function bundleReplay(): string {
  const esbuild = loadEsbuild();
  const outfile = join(mkdtempSync(join(tmpdir(), 'mcop-replay-')), 'replay.cjs');
  esbuild.buildSync({
    stdin: {
      contents: `
        import { NovaNeoEncoder } from './src/core/novaNeoEncoder.ts';
        import { StigmergyV5 } from './src/core/stigmergyV5.ts';
        import { HolographicEtch } from './src/core/holographicEtch.ts';
        import { SynthesisProvenanceTracer } from './src/core/provenanceTracer.ts';
        const tracer = new SynthesisProvenanceTracer(
          new NovaNeoEncoder({ dimensions: 16, normalize: true }),
          new StigmergyV5({ resonanceThreshold: 0 }),
          new HolographicEtch({ confidenceFloor: -1 }),
        );
        const first = tracer.synthesize('alpha', { note: 'replay' });
        const second = tracer.synthesize('beta', { note: 'replay' });
        process.stdout.write(JSON.stringify({
          roots: [first.root, second.root],
          hashes: [...first.events, ...second.events].map((event) => event.hash),
          details: [...first.events, ...second.events].map((event) => event.details),
          traceIds: [first.resonance.traceId, second.resonance.traceId],
          etchHashes: [first.etchHash, second.etchHash],
        }));
      `,
      resolveDir: root,
      sourcefile: 'replay-entry.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'silent',
  });
  return outfile;
}

function runReplay(script: string): string {
  const child = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  if (child.status !== 0) {
    throw new Error(child.stderr || `replay process exited ${child.status}`);
  }
  return child.stdout;
}

describe('synthesis step across processes', () => {
  it('emits the same root, trace ids, and event chain from two processes', () => {
    const script = bundleReplay();
    try {
      const first = runReplay(script);
      const second = runReplay(script);
      expect(second).toBe(first);
      const parsed = JSON.parse(first) as { roots: string[]; hashes: string[] };
      expect(parsed.roots).toHaveLength(2);
      expect(parsed.roots[0]).toMatch(/^[0-9a-f]{64}$/);
      expect(parsed.hashes).toHaveLength(8);
    } finally {
      rmSync(join(script, '..'), { recursive: true, force: true });
    }
  });
});
