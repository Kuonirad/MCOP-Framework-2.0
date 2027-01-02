#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Kevin John Kull (Kuonirad) and KullAILABS MCOP Framework contributors
// Install the hash-pinned Python package the parity gate imports.
//
// `pnpm parity:check` runs system Python against mcop.triad. That module
// imports rfc8785. This script installs the same pin CI uses, into the
// interpreter the parity gate will select.

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARITY_REQUIREMENTS_REL, formatPythonCommand, selectPython } from './python-interpreter.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

let python;
try {
  python = selectPython({ repoRoot });
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const args = [
  ...python.prefixArgs,
  '-m',
  'pip',
  'install',
  '--require-hashes',
  '--no-deps',
  '-r',
  PARITY_REQUIREMENTS_REL,
];
const invocation = formatPythonCommand({ command: python.command, prefixArgs: args });
process.stdout.write(`Installing parity runtime with ${invocation}\n`);
const result = spawnSync(python.command, args, {
  cwd: repoRoot,
  stdio: 'inherit',
});
if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);
