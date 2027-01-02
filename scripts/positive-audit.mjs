#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const {
  appendMeasurementLoopToReport,
  buildPositiveLoopSnapshot,
  readLatestSnapshot,
  renderPositiveLedger,
  renderShieldsEndpoints,
} = loadPositiveMeasurementLoop();
const checks = [
  ['TypeScript app resonance', ['pnpm', ['exec', 'tsc', '-p', 'tsconfig.json', '--pretty', 'false']]],
  ['TypeScript core resonance', ['pnpm', ['--filter', '@kullailabs/mcop-core', 'exec', 'tsc', '-p', 'tsconfig.json', '--pretty', 'false']]],
  ['Lint resonance', ['pnpm', ['lint']]],
  ['Test resonance', ['pnpm', ['test', '--', '--runInBand']]],
  ['Parity resonance', ['pnpm', ['parity:check']]],
  ['Documentation resonance', ['pnpm', ['docs:guard']]],
  ['Placement resonance', ['pnpm', ['audit:placement']]],
  ['SBOM generation resonance', ['pnpm', ['sbom']]],
  ['SBOM validation resonance', ['pnpm', ['sbom:validate']]],
];

const checksPath = join(root, 'audit', 'positive-audit-checks.json');
const signalsPath = join(root, 'audit', 'positive-impact-signals.json');
const reportPath = join(root, 'docs', 'POSITIVE_IMPACT_REPORT.md');
const consolidatedReportPath = join(root, 'docs', 'positive-impact-report.json');
const shareReportPath = join(root, 'docs', 'positive-impact-share.md');
const badgePath = join(root, 'docs', 'badges', 'positive-impact.svg');
const ledgerPath = join(root, 'audit', 'positive-resonance-ledger.md');
const metricsDir = join(root, '.github', 'metrics');

function runAudit() {
  const startedAt = new Date().toISOString();
  const results = [];

  for (const [label, [command, args]] of checks) {
    const started = Date.now();
    const result = runCheckCommand(command, args);
    const durationMs = Date.now() - started;
    const passed = result.status === 0;
    results.push({
      label,
      command: `${command} ${args.join(' ')}`,
      passed,
      durationMs,
      output: [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n').slice(-4000),
    });
    process.stdout.write(`${passed ? '✨' : '⚠️'} ${label} (${durationMs}ms)\n`);
    if (!passed) {
      process.stdout.write(results.at(-1).output + '\n');
      const kind = classifyAuditStop(result);
      process.stderr.write(formatAuditAbort(label, kind, result.status));
      process.exit(result.status && result.status !== 0 ? result.status : 1);
    }
  }

  if (!shouldPublishImpactReport(results)) {
    process.stderr.write(formatAuditAbort('positive audit', 'errored', 1));
    process.exit(1);
  }
  writePositiveImpactReport(results, startedAt);
  process.stdout.write('🌱 Positive Impact Report generated.\n');
}

export function writePositiveImpactReport(checkResults, capturedAt) {
  if (!shouldPublishImpactReport(checkResults)) {
    throw new Error(
      'Refusing to publish a positive impact score from a partial or failed audit.',
    );
  }
  const passed = checkResults.filter((result) => result.passed).length;
  const total = checkResults.length;
  const score = total === 0 ? 0 : Math.round((passed / total) * 100);

  // Phase 1 of the operational positive-impact recursion: route the live
  // check results through the MCOP kernels (NOVA-NEO, Holographic Etch,
  // PositiveResonanceAmplifier, Proteome) and let the report cite the actual
  // scoring events it was generated from. The auditor is TypeScript, so we
  // execute it through Jest — the same vehicle `benchmark:refresh` uses to run
  // typed code at script time without a separate build pipeline.
  const audit = generateImpactSignals(checkResults, capturedAt);
  const commitHash = resolveCommitHash();

  mkdirSync(dirname(reportPath), { recursive: true });
  mkdirSync(dirname(badgePath), { recursive: true });
  mkdirSync(dirname(ledgerPath), { recursive: true });
  mkdirSync(metricsDir, { recursive: true });

  const previousLedger = readOptionalFile(ledgerPath);
  const previousReport = readOptionalFile(reportPath);
  const existingDeltas = previousLedger
    ? extractSection(previousReport, '## Measurement Loop Deltas')
    : '';
  const snapshot = buildPositiveLoopSnapshot({
    capturedAt,
    commitHash,
    score,
    audit,
  });
  const baseReport = renderReport({ capturedAt, score, checkResults, audit });
  const reportInput = existingDeltas
    ? `${baseReport.trimEnd()}\n\n${existingDeltas}`
    : baseReport;
  const reportWithDeltas = appendMeasurementLoopToReport(
    reportInput,
    snapshot,
    readLatestSnapshot(previousLedger),
  );

  writeFileSync(reportPath, reportWithDeltas);
  writeFileSync(badgePath, renderBadge(score));
  writeFileSync(ledgerPath, renderPositiveLedger(previousLedger, snapshot));
  for (const [filename, endpoint] of Object.entries(renderShieldsEndpoints(snapshot))) {
    writeFileSync(join(metricsDir, filename), `${JSON.stringify(endpoint, null, 2)}\n`);
  }
  writeFileSync(
    consolidatedReportPath,
    `${JSON.stringify(
      {
        capturedAt,
        commitHash,
        score,
        metrics: audit?.metrics ?? null,
        substrate: audit?.substrate ?? null,
        checks: checkResults.map(({ label, passed, durationMs }, index) => {
          const skippedEtch = audit?.checks?.[index]?.skippedEtch;
          return { label, passed, durationMs, ...(skippedEtch && { skippedEtch }) };
        }),
        merkleRoot: audit?.metrics?.merkleRoot ?? null,
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    shareReportPath,
    renderShareMarkdown({
      capturedAt,
      score,
      checkResults,
      audit,
      commitHash,
    }),
  );
}

/**
 * Captures the live check matrix, runs the Impact Auditor over it via Jest,
 * and returns the primitive-derived signals. Returns `null` (and the report
 * falls back to a verification-only view) if the auditor cannot run — we never
 * fabricate metrics.
 */
function generateImpactSignals(checkResults, capturedAt) {
  try {
    mkdirSync(dirname(checksPath), { recursive: true });
    writeFileSync(
      checksPath,
      `${JSON.stringify(
        {
          capturedAt,
          checks: checkResults.map(({ label, command, passed, durationMs }) => ({
            label,
            command,
            passed,
            durationMs,
          })),
        },
        null,
        2,
      )}\n`,
    );

    const jestBin = join(root, 'node_modules', 'jest', 'bin', 'jest.js');
    if (!existsSync(jestBin)) return null;
    const gen = spawnSync(
      process.execPath,
      [jestBin, '--runInBand', '--silent', '--testPathPatterns', 'impactAuditor'],
      {
        cwd: root,
        env: { ...process.env, POSITIVE_IMPACT_GENERATE: '1', POSITIVE_AUDIT_CHILD: '1' },
        encoding: 'utf8',
        stdio: 'pipe',
      },
    );
    if (gen.status !== 0) return null;
    const signals = readOptionalFile(signalsPath);
    return signals ? JSON.parse(signals) : null;
  } catch {
    return null;
  }
}

function renderReport({ capturedAt, score, checkResults, audit }) {
  const verificationRows = checkResults
    .map((result) => {
      const signal = audit?.checks?.find((c) => c.label === result.label);
      const hint = signal ? signal.propagationHint : '—';
      const domain = signal ? signal.domain : '—';
      return `| ${result.label} | ${result.passed ? 'Radiating' : 'Needs positive attention'} | ${domain} | ${hint} | \`${result.command}\` | ${result.durationMs} |`;
    })
    .join('\n');

  const header =
    `# Positive Impact Report\n\n` +
    `Generated: ${capturedAt}\n\n` +
    `This report is Positive Building of reproducible trust. It records the local\n` +
    `suite that keeps MCOP-Framework-2.0 joyful, adoptable, and provenance-rich.\n\n`;

  const metricsBlock = audit
    ? renderPrimitiveMetrics(audit, score)
    : renderFallbackMetrics(score);

  const verificationBlock =
    `## Verification resonance\n\n` +
    `| Layer | State | Domain | Propagation | Command | Duration ms |\n` +
    `|:---|:---|:---|:---|:---|---:|\n${verificationRows}\n`;

  const citationsBlock = audit ? renderCitations(audit) : '';

  return header + metricsBlock + verificationBlock + citationsBlock;
}

function renderPrimitiveMetrics(audit, score) {
  const m = audit.metrics;
  const substrate = audit.substrate
    ? `| Substrate equilibrium (Proteome) | ${round(audit.substrate.equilibriumScore)} |\n`
    : '';
  return (
    `These metrics are **executed by MCOP primitives**, not declared. The live\n` +
    `verification results were encoded by NOVA-NEO, scored as eudaimonic etches by\n` +
    `Holographic Etch, recorded as Merkle-chained growth events by the\n` +
    `PositiveResonanceAmplifier, and conditioned a Proteome substrate. See the\n` +
    `MCOP kernel citations below for the exact scoring events.\n\n` +
    `| Metric | Value |\n|:---|---:|\n` +
    `| Positive impact score | ${score}% |\n` +
    `| Contributor joy | ${round(m.contributorJoy)} |\n` +
    `| Adoption velocity | ${round(m.adoptionVelocity)} |\n` +
    `| Beneficial outcome amplification | ${round(m.beneficialOutcomeAmplification)} |\n` +
    `| Growth events | ${m.growthEvents} |\n` +
    substrate +
    `| Growth ledger Merkle root | \`${m.merkleRoot ?? 'n/a'}\` |\n\n`
  );
}

function renderFallbackMetrics(score) {
  return (
    `> ⚠️ Primitive-derived signals were unavailable this run (the Impact Auditor\n` +
    `> could not be executed). Only the verification resonance below is reported;\n` +
    `> no impact metrics are fabricated.\n\n` +
    `| Metric | Value |\n|:---|---:|\n` +
    `| Positive impact score | ${score}% |\n\n`
  );
}

function renderShareMarkdown({ capturedAt, score, checkResults, audit, commitHash }) {
  const passed = checkResults.filter((result) => result.passed).length;
  const total = checkResults.length;
  const checksLine = `Verification: ${passed}/${total} checks passed.`;
  const commitLine = `Commit: \`${shortCommitHash(commitHash)}\`.`;
  const repoLink = '[MCOP Framework 2.0](https://github.com/Kuonirad/MCOP-Framework-2.0)';

  if (!audit) {
    return (
      `# Positive Impact Verification\n\n` +
      `The Impact Auditor was unavailable for this run; no impact metrics are fabricated.\n\n` +
      `- Verification score: **${score}%**\n` +
      `- ${checksLine}\n` +
      `- ${commitLine}\n` +
      `- ${repoLink}\n\n` +
      `Captured: ${capturedAt}\n`
    );
  }

  const metrics = audit.metrics;
  return (
    `# Positive Impact Snapshot\n\n` +
    `**${score}%** positive audit score for ${repoLink}.\n\n` +
    `- Contributor joy: **${round(metrics.contributorJoy)}**\n` +
    `- Adoption velocity: **${round(metrics.adoptionVelocity)}**\n` +
    `- Beneficial outcome amplification: **${round(metrics.beneficialOutcomeAmplification)}**\n` +
    `- Growth events: **${metrics.growthEvents}**\n` +
    `- Merkle root: \`${shortHash(metrics.merkleRoot)}\`\n` +
    `- ${checksLine}\n` +
    `- ${commitLine}\n\n` +
    `Captured: ${capturedAt}\n`
  );
}

function renderCitations(audit) {
  if (!Array.isArray(audit.citations) || audit.citations.length === 0) return '';
  const rows = audit.citations
    .map((c) => `| ${c.kernel} | ${c.signal} | \`${shortHash(c.hash)}\` | ${c.backs} |`)
    .join('\n');
  return (
    `\n## MCOP kernel citations\n\n` +
    `Each row is operational evidence — a real scoring event or Merkle root the\n` +
    `report above was generated from.\n\n` +
    `| Kernel | Signal | Hash | Backs |\n|:---|:---|:---|:---|\n${rows}\n`
  );
}

function shortHash(hash) {
  if (typeof hash !== 'string') return 'n/a';
  return hash.length > 20 ? `${hash.slice(0, 16)}…${hash.slice(-4)}` : hash;
}

function shortCommitHash(hash) {
  return typeof hash === 'string' ? hash.slice(0, 7) : 'n/a';
}

function renderBadge(score) {
  const label = 'positive impact';
  const value = `${score}%`;
  const labelWidth = 104;
  const valueWidth = 48;
  const width = labelWidth + valueWidth;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${label}: ${value}">\n` +
    `<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>\n` +
    `<clipPath id="r"><rect width="${width}" height="20" rx="3" fill="#fff"/></clipPath>\n` +
    `<g clip-path="url(#r)"><rect width="${labelWidth}" height="20" fill="#0d1117"/><rect x="${labelWidth}" width="${valueWidth}" height="20" fill="#00ff88"/><rect width="${width}" height="20" fill="url(#s)"/></g>\n` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">\n` +
    `<text aria-hidden="true" x="${labelWidth * 5}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${(labelWidth - 10) * 10}">${label}</text>\n` +
    `<text x="${labelWidth * 5}" y="140" transform="scale(.1)" fill="#fff" textLength="${(labelWidth - 10) * 10}">${label}</text>\n` +
    `<text aria-hidden="true" x="${(labelWidth + valueWidth / 2) * 10}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${(valueWidth - 10) * 10}">${value}</text>\n` +
    `<text x="${(labelWidth + valueWidth / 2) * 10}" y="140" transform="scale(.1)" fill="#0d1117" textLength="${(valueWidth - 10) * 10}">${value}</text>\n` +
    `</g>\n</svg>\n`;
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

export function shouldPublishImpactReport(checkResults) {
  return Array.isArray(checkResults)
    && checkResults.length > 0
    && checkResults.every((result) => result.passed === true);
}

export function classifyAuditStop(result) {
  const output = [result?.stdout, result?.stderr, result?.error?.message]
    .filter(Boolean)
    .join('\n');
  const environmentError = result?.error != null
    || result?.status == null
    || /ModuleNotFoundError|cannot import rfc8785|Python 3 interpreter not found/.test(output);
  return environmentError ? 'errored' : 'failed';
}

export function formatAuditAbort(label, kind, status) {
  const exitCode = status ?? 1;
  const article = kind === 'errored' ? 'An' : 'A';
  return (
    `\nPositive audit aborted: ${label} ${kind} (exit ${exitCode}).\n` +
    'Refusing to publish a positive impact score. ' +
    `${article} ${kind} check is not a lower percentage, and the report, badge, and ledger were left unchanged.\n`
  );
}

export { buildCheckInvocation, renderReport, renderBadge, renderShareMarkdown };

function runCheckCommand(command, args) {
  const [childCommand, childArgs] = buildCheckInvocation(command, args);
  return spawnSync(childCommand, childArgs, {
    cwd: root,
    env: { ...process.env, POSITIVE_AUDIT_CHILD: '1' },
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

function buildCheckInvocation(
  command,
  args,
  { platform = process.platform, env = process.env } = {},
) {
  // Windows cannot execute pnpm's .cmd shim directly via spawnSync. Use the
  // configured command processor, disable AutoRun hooks, and keep POSIX hosts
  // on direct argv execution so no shell parsing is introduced there.
  const childCommand = platform === 'win32'
    ? (env.ComSpec || 'cmd.exe')
    : command;
  const childArgs = platform === 'win32'
    ? ['/d', '/s', '/c', command, ...args]
    : args;
  return [childCommand, childArgs];
}

function readOptionalFile(pathname) {
  try {
    return readFileSync(pathname, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return '';
    throw error;
  }
}

function extractSection(content, heading) {
  const start = content.indexOf(heading);
  return start === -1 ? '' : content.slice(start);
}

function resolveCommitHash() {
  if (process.env.MCOP_POSITIVE_COMMIT) return process.env.MCOP_POSITIVE_COMMIT;
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.status === 0) return result.stdout.trim();
  return 'archive-no-git';
}

function loadPositiveMeasurementLoop() {
  registerTypeScriptLoader();
  return require(join(root, 'src', 'audit', 'positiveMeasurementLoop.ts'));
}

function registerTypeScriptLoader() {
  if (require.extensions['.ts']) return;
  const ts = require('typescript');
  require.extensions['.ts'] = (module, filename) => {
    const source = readFileSync(filename, 'utf8');
    const output = ts.transpileModule(source, {
      fileName: filename,
      compilerOptions: {
        esModuleInterop: true,
        isolatedModules: false,
        module: ts.ModuleKind.CommonJS,
        moduleResolution: ts.ModuleResolutionKind.Node10,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    module._compile(output, filename);
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runAudit();
}
