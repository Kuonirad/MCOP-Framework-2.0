#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Kevin John Kull (Kuonirad) and KullAILABS MCOP Framework contributors
// Portable launcher for scripts/self_audit.py.
//
// package.json must not call a bare `python` binary: many Linux and macOS
// images only provide `python3`.

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectPython } from './python-interpreter.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repoRoot, 'scripts', 'self_audit.py');

let python;
try {
  python = selectPython({ repoRoot });
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const result = spawnSync(
  python.command,
  [...python.prefixArgs, script, ...process.argv.slice(2)],
  { cwd: repoRoot, stdio: 'inherit' },
);
if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);
