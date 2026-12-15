#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Kevin John Kull (Kuonirad) and KullAILABS MCOP Framework contributors
// Shared Python 3 resolution for repo scripts.
//
// POSIX images often have `python3` and no `python`. Windows often has the
// opposite. Prefer an explicit interpreter, then an active or project virtualenv,
// then the platform's usual command names. Never assume a bare `python` binary.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

export const PARITY_REQUIREMENTS_REL = '.github/requirements/parity-runtime.txt';

export function formatPythonCommand(candidate) {
  return [candidate.command, ...candidate.prefixArgs].join(' ');
}

export function probeCode(requireModule) {
  if (!requireModule) return 'import sys';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(requireModule)) {
    throw new Error(`Refusing to probe an unsafe Python module name: ${requireModule}`);
  }
  return `import ${requireModule}`;
}

export function pythonCandidates({
  platform = process.platform,
  env = process.env,
  repoRoot = '',
} = {}) {
  const candidates = [];
  const push = (command, prefixArgs = []) => {
    if (!command) return;
    const key = `${command}\0${prefixArgs.join('\0')}`;
    if (candidates.some((candidate) => `${candidate.command}\0${candidate.prefixArgs.join('\0')}` === key)) {
      return;
    }
    candidates.push({ command, prefixArgs });
  };

  if (env.MCOP_PYTHON) push(env.MCOP_PYTHON);

  const venvRoot = env.VIRTUAL_ENV;
  if (venvRoot) {
    push(join(venvRoot, platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'));
  }

  if (repoRoot) {
    const projectVenv = join(repoRoot, '.venv');
    push(join(projectVenv, platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'));
  }

  if (platform === 'win32') {
    // Prefer `python` over the `py` launcher. `py` can point at a different
    // install whose site-packages do not contain the pinned parity dependency.
    push('python');
    push('py', ['-3']);
    push('python3');
  } else {
    push('python3');
    push('python');
  }

  return candidates;
}

export function isInterpreterMissing(result) {
  return (
    result?.error?.code === 'ENOENT' ||
    (result?.status === 9009 && /Python was not found/i.test(result?.stderr || ''))
  );
}

export function missingRfc8785Message(command, prefixArgs = []) {
  const python = formatPythonCommand({ command, prefixArgs });
  return [
    `Parity Guardian: ${python} cannot import rfc8785.`,
    'Cross-runtime canonical JSON (RFC 8785) needs this package. It is a required',
    'dependency of mcop_package (see pyproject.toml) and is hash-pinned for the',
    `parity gate in ${PARITY_REQUIREMENTS_REL}.`,
    '',
    'Install it, then re-run pnpm parity:check:',
    '',
    '  pnpm parity:deps',
    '',
    'That runs:',
    `  ${python} -m pip install --require-hashes --no-deps -r ${PARITY_REQUIREMENTS_REL}`,
    '',
    'An editable install of the Python package also satisfies it:',
    `  ${python} -m pip install -e './mcop_package'`,
  ].join('\n');
}

export function selectPython({
  spawn = spawnSync,
  platform = process.platform,
  env = process.env,
  repoRoot = '',
  requireModule,
} = {}) {
  const candidates = pythonCandidates({ platform, env, repoRoot });
  const code = probeCode(requireModule);
  const failures = [];

  for (const candidate of candidates) {
    const out = spawn(candidate.command, [...candidate.prefixArgs, '-c', code], {
      encoding: 'utf8',
    });
    if (isInterpreterMissing(out)) continue;
    if (out.status === 0) return candidate;
    failures.push({ candidate, out });
  }

  if (failures.length === 0) {
    const tried = candidates.map(formatPythonCommand).join(', ');
    const error = new Error(
      `Python 3 interpreter not found. Tried: ${tried}. Install Python 3 and re-run.`,
    );
    error.code = 'PYTHON_NOT_FOUND';
    throw error;
  }

  const missingDep = requireModule
    ? failures.find((failure) =>
      new RegExp(`ModuleNotFoundError: No module named ['"]${requireModule}['"]`).test(
        failure.out.stderr || '',
      ),
    )
    : undefined;

  if (missingDep && requireModule === 'rfc8785') {
    const error = new Error(
      missingRfc8785Message(missingDep.candidate.command, missingDep.candidate.prefixArgs),
    );
    error.code = 'MISSING_PYTHON_DEP';
    throw error;
  }

  const { candidate, out } = failures[0];
  const error = new Error(
    `Python probe failed via ${formatPythonCommand(candidate)} (exit ${out.status}): ${
      out.stderr || out.error?.message || ''
    }`,
  );
  error.code = 'PYTHON_PROBE_FAILED';
  throw error;
}
