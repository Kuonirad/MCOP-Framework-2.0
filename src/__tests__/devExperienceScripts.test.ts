// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Kevin John Kull (Kuonirad) and KullAILABS MCOP Framework contributors
/**
 * @jest-environment node
 *
 * Locks the developer-experience contracts for the parity gate, the positive
 * audit publisher, and the self-audit launcher.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

describe('developer-experience audit scripts', () => {
  it('keeps self-audit off a bare python binary and exposes parity:deps', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };

    expect(pkg.scripts['self:audit']).toBe('node scripts/self-audit.mjs');
    expect(pkg.scripts['self:audit']).not.toMatch(/^python(\s|$)/);
    expect(pkg.scripts['parity:deps']).toBe('node scripts/parity-deps.mjs');
    expect(pkg.scripts['parity:check']).toContain('scripts/parity-guardian.mjs');
  });

  it('refuses a partial positive-impact score and names a missing rfc8785 install', () => {
    const result = execFileSync('node', ['scripts/dev-experience.self-test.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });

    expect(result).toContain('dev-experience self-test ok');
  });
});
