#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Kevin John Kull (Kuonirad) and KullAILABS MCOP Framework contributors
// Assertions for the parity / positive-audit / self-audit developer experience.
// Run via `node scripts/dev-experience.self-test.mjs` or the Jest wrapper.

import assert from 'node:assert/strict';
import {
  classifyAuditStop,
  formatAuditAbort,
  shouldPublishImpactReport,
  writePositiveImpactReport,
} from './positive-audit.mjs';
import {
  missingRfc8785Message,
  probeCode,
  pythonCandidates,
  selectPython,
} from './python-interpreter.mjs';

assert.equal(
  shouldPublishImpactReport([
    { passed: true },
    { passed: false },
  ]),
  false,
);
assert.equal(shouldPublishImpactReport([{ passed: true }]), true);
assert.equal(shouldPublishImpactReport([]), false);
assert.throws(
  () => writePositiveImpactReport(
    [{ label: 'Parity resonance', passed: false, command: 'pnpm parity:check', durationMs: 1 }],
    '2026-01-01T00:00:00.000Z',
  ),
  /Refusing to publish a positive impact score/,
);

assert.equal(
  classifyAuditStop({
    status: 1,
    stderr: "ModuleNotFoundError: No module named 'rfc8785'\n",
  }),
  'errored',
);
assert.equal(
  classifyAuditStop({
    status: 1,
    stderr: 'Parity Guardian: python3 cannot import rfc8785.\n',
  }),
  'errored',
);
assert.equal(
  classifyAuditStop({ status: 1, stderr: 'PARITY FAIL: diverged on tensor_sha256\n' }),
  'failed',
);
assert.equal(classifyAuditStop({ status: null, error: { message: 'spawn ENOENT' } }), 'errored');

const abort = formatAuditAbort('Parity resonance', 'errored', 1);
assert.match(abort, /Positive audit aborted: Parity resonance errored \(exit 1\)/);
assert.match(abort, /Refusing to publish a positive impact score/);
assert.match(abort, /not a lower percentage/);
assert.match(abort, /left unchanged/);

const linux = pythonCandidates({ platform: 'linux', env: {}, repoRoot: '' });
assert.deepEqual(
  linux.map((candidate) => candidate.command),
  ['python3', 'python'],
);

const windows = pythonCandidates({ platform: 'win32', env: {}, repoRoot: '' });
assert.deepEqual(
  windows.map((candidate) => [candidate.command, candidate.prefixArgs]),
  [
    ['python', []],
    ['py', ['-3']],
    ['python3', []],
  ],
);

const venvFirst = pythonCandidates({
  platform: 'linux',
  env: { VIRTUAL_ENV: '/opt/venv', MCOP_PYTHON: '/opt/pin/python' },
  repoRoot: '/repo',
});
assert.equal(venvFirst[0].command, '/opt/pin/python');
assert.equal(venvFirst[1].command, '/opt/venv/bin/python');
assert.equal(venvFirst[2].command, '/repo/.venv/bin/python');

const message = missingRfc8785Message('python3');
assert.match(message, /cannot import rfc8785/);
assert.match(message, /pnpm parity:deps/);
assert.match(message, /\.github\/requirements\/parity-runtime\.txt/);
assert.match(message, /python3 -m pip install --require-hashes --no-deps/);

const importRfc = ['-c', probeCode('rfc8785')];

function spawnFrom(map) {
  return (command, args) => {
    const key = [command, ...args].join('\0');
    return map[key] ?? { status: null, error: { code: 'ENOENT' }, stderr: '', stdout: '' };
  };
}

const selected = selectPython({
  platform: 'linux',
  env: {},
  repoRoot: '',
  requireModule: 'rfc8785',
  spawn: spawnFrom({
    [`python3\0${importRfc.join('\0')}`]: {
      status: 1,
      stderr: "ModuleNotFoundError: No module named 'rfc8785'\n",
      stdout: '',
    },
    [`python\0${importRfc.join('\0')}`]: { status: 0, stderr: '', stdout: '' },
  }),
});
assert.equal(selected.command, 'python');

assert.throws(
  () => selectPython({
    platform: 'linux',
    env: {},
    repoRoot: '',
    requireModule: 'rfc8785',
    spawn: spawnFrom({
      [`python3\0${importRfc.join('\0')}`]: {
        status: 1,
        stderr: "ModuleNotFoundError: No module named 'rfc8785'\n",
        stdout: '',
      },
    }),
  }),
  (error) => error.code === 'MISSING_PYTHON_DEP' && /pnpm parity:deps/.test(error.message),
);

assert.throws(
  () => selectPython({
    platform: 'linux',
    env: {},
    repoRoot: '',
    spawn: spawnFrom({}),
  }),
  (error) => error.code === 'PYTHON_NOT_FOUND' && /python3/.test(error.message),
);

process.stdout.write('dev-experience self-test ok\n');
