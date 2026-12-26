// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Kevin John Kull (Kuonirad) and KullAILABS MCOP Framework contributors
/**
 * @fileoverview The pre-registered, multi-rater, held-out efficacy program.
 *
 * A projected fit is a synthetic diagnostic. Assess outcomes on separate tasks
 * with a protocol and rater panel controlled by the evaluator.
 *
 *   1. A {@link SealedPreRegistration} freezes the hypothesis, rubric,
 *      reliability floor, and decision rule before any output is rated.
 *   2. A {@link HeldOutVault} keeps the evaluation tasks behind a capability
 *      gate the optimiser is never given, and a leakage scan checks the supplied
 *      context for held-out identifiers.
 *   3. Several independent, blinded raters score treatment vs control outputs;
 *      Krippendorff's alpha gates whether they agreed enough to adjudicate.
 *   4. A distribution-free effect size with a seeded bootstrap CI decides the
 *      pre-registered hypothesis.
 *
 * The host authenticates raters, isolates systems between runs and keeps
 * evaluation data out of training. Replaying identical scores, settings and
 * clock values reproduces the report.
 */

import { snapshot } from '../core/snapshot';
import { canonicalDigest } from '../core/canonicalEncoding';
import {
  detectLeakage,
  HeldOutVault,
  type EvaluatorCapability,
} from './isolationBarrier';
import {
  krippendorffAlpha,
  type RatingMatrix,
} from './interRaterReliability';
import {
  bootstrapCI,
  cliffsDelta,
  hodgesLehmannShift,
  mannWhitneyU,
  median,
} from './statistics';
import { validateProtocol, verifyPreRegistration } from './preRegistration';
import type {
  Arm,
  BlindedItem,
  EfficacyOutput,
  EfficacyReport,
  EfficacyVerdict,
  Rater,
  SealedPreRegistration,
  SystemUnderTest,
} from './types';

export interface RunEfficacyOptions {
  /** Clock override for deterministic provenance in tests. */
  now?: () => Date;
  /**
   * The exact context the tuner consumed (serialised Stigmergy traces / etches).
   * When provided, it is scanned for held-out task leakage; a hit invalidates
   * the run. Omit only when there is no optimiser in the loop.
   */
  observedTunerContext?: unknown;
}

export interface EfficacyInputs {
  sealed: SealedPreRegistration;
  vault: HeldOutVault;
  capability: EvaluatorCapability;
  systems: ReadonlyArray<SystemUnderTest>;
  raters: ReadonlyArray<Rater>;
}

/** Runs the full program and returns a Merkle-sealed {@link EfficacyReport}. */
export async function runEfficacyProgram(
  inputs: EfficacyInputs,
  options: RunEfficacyOptions = {},
): Promise<EfficacyReport> {
  const { vault, capability } = inputs;
  const sealed = snapshot(inputs.sealed);
  const systems = inputs.systems.map(s => ({ id: s.id, arm: s.arm, run: s.run.bind(s) }));
  const raters = inputs.raters
    .filter(r => r.origin === 'independent')
    .map(r => ({ id: r.id, rate: r.rate.bind(r) }));
  const now = options.now ?? (() => new Date());
  const generatedAt = now().toISOString();

  const treatmentSystems = systems.filter((s) => s.arm === 'treatment');
  const controlSystems = systems.filter((s) => s.arm === 'control');
  if (treatmentSystems.length === 0 || controlSystems.length === 0) {
    throw new Error('runEfficacyProgram requires at least one treatment and one control system.');
  }
  if (raters.length < 2) {
    throw new Error('runEfficacyProgram requires at least two raters with independent origin.');
  }

  for (const group of [systems, raters]) {
    const ids = group.map(entry => entry.id.trim().toLowerCase());
    if (ids.includes('') || new Set(ids).size !== ids.length) {
      throw new Error('Systems and raters each require distinct non-empty IDs.');
    }
  }
  if (treatmentSystems.length + controlSystems.length !== systems.length) {
    throw new Error('Invalid evaluation arm.');
  }

  // ---- Protocol integrity gates (precede everything else) -----------------
  const preRegValid = verifyPreRegistration(sealed);
  const commitmentMatches = sealed.protocol.heldOutCommitment === vault.commitment;
  const preRegisteredBeforeResults = Date.parse(sealed.sealedAt) < Date.parse(generatedAt);

  const errors = validateProtocol(sealed.protocol);
  if (errors.length) throw new Error(errors.join(' '));
  const protocolViolations: string[] = [];
  if (!preRegValid) protocolViolations.push('pre-registration hash does not verify');
  if (!commitmentMatches) {
    protocolViolations.push('held-out commitment does not match the sealed protocol');
  }
  if (!preRegisteredBeforeResults) {
    protocolViolations.push('pre-registration was not sealed strictly before results');
  }

  // ---- Reveal held-out tasks (capability-gated) ---------------------------
  const tasks = vault.reveal(capability);

  // ---- Leakage scan over the optimiser's observed context -----------------
  const leakage =
    options.observedTunerContext === undefined
      ? { checked: false, violations: [] as string[] }
      : detectLeakage(options.observedTunerContext, vault, capability);

  // ---- Produce outputs, then blind them for rating ------------------------
  const rubricMin = sealed.protocol.rubric.min;
  const rubricMax = sealed.protocol.rubric.max;

  interface ScoredUnit {
    taskId: string;
    arm: Arm;
    systemId: string;
    ratings: Array<number | null>;
  }

  const nonce = canonicalDigest({ salt: vault.revealSalt(capability), seal: sealed.preRegistrationHash });
  const blinded: BlindedItem[] = [];
  const units: ScoredUnit[] = [];

  for (const system of systems) {
    for (const task of tasks) {
      const output: EfficacyOutput = await system.run(snapshot(task));
      if (output.taskId !== task.id) throw new Error('Evaluation output task ID mismatch.');
      const handle = canonicalDigest({
        kind: 'mcop-blinded-item',
        i: blinded.length,
        nonce,
      });
      blinded.push({ handle, task, output: { taskId: task.id, content: snapshot(output.content) } });
      units.push({ taskId: task.id, arm: system.arm, systemId: system.id, ratings: [] });
    }
  }

  // Each rater scores every blinded item; abstentions (null) are preserved.
  // A private, reproducible order per judge avoids revealing arm blocks by position.
  for (const rater of raters) {
    const order = blinded.map(({ handle }, u) => ({
      u, key: canonicalDigest({ nonce, handle, rater: rater.id }),
    })).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    for (const { u } of order) {
      const raw = await rater.rate(snapshot(blinded[u]));
      const score = raw === null || !Number.isFinite(raw) || raw < rubricMin || raw > rubricMax
        ? null
        : raw;
      units[u].ratings.push(score);
    }
  }

  // ---- Inter-rater reliability (the adjudication gate) --------------------
  const metric = sealed.protocol.reliability.metric;
  const floor = sealed.protocol.reliability.floor;
  const toMatrix = (arm?: Arm): RatingMatrix =>
    units.filter((row) => arm === undefined || row.arm === arm).map((row) => row.ratings);

  const treatmentAlpha = krippendorffAlpha(toMatrix('treatment'), metric).alpha;
  const controlAlpha = krippendorffAlpha(toMatrix('control'), metric).alpha;
  const { alpha: pooledAlpha, usableUnits } = krippendorffAlpha(toMatrix(), metric);
  const complete = usableUnits === units.length && units.length > 0;
  const meetsFloor = complete && Number.isFinite(pooledAlpha) && pooledAlpha >= floor;

  // ---- Per-item aggregation → treatment vs control samples ----------------
  // A missing unit makes the verdict inconclusive. Keep even the descriptive
  // samples aligned by task so incomplete arms cannot shift the pairing.
  const incomplete = new Set(units.filter(row => row.ratings.filter(r => r !== null).length < 2)
    .map(row => row.taskId));
  const aggregateByTask = (arm: Arm): number[] => {
    const byTask = new Map<string, number[]>();
    for (const row of units) {
      if (row.arm !== arm || incomplete.has(row.taskId)) continue;
      const present = row.ratings.filter((r): r is number => r !== null && Number.isFinite(r));
      const taskScores = byTask.get(row.taskId) ?? [];
      taskScores.push(median(present)); // median across raters for this output
      byTask.set(row.taskId, taskScores);
    }
    // If an arm has multiple systems, average their per-task medians.
    const out: number[] = [];
    for (const scores of byTask.values()) {
      out.push(scores.reduce((a, b) => a + b, 0) / scores.length);
    }
    return out;
  };

  const treatmentScores = aggregateByTask('treatment');
  const controlScores = aggregateByTask('control');

  // ---- Effect size + inference --------------------------------------------
  const { delta, magnitude } = cliffsDelta(treatmentScores, controlScores);
  const hl = hodgesLehmannShift(treatmentScores, controlScores);
  const mw = mannWhitneyU(treatmentScores, controlScores);
  const rule = sealed.protocol.decisionRule;
  const boot = bootstrapCI(
    treatmentScores,
    controlScores,
    (t, c) => cliffsDelta(t, c).delta,
    { resamples: rule.bootstrapResamples, ciLevel: rule.ciLevel, seed: rule.seed, paired: rule.sampling === 'paired-tasks' },
  );

  // ---- Verdict (precedence: integrity → leakage → reliability → effect) ---
  let verdict: EfficacyVerdict;
  let rationale: string;

  const directionOk =
    rule.direction === 'two-sided'
      ? Math.abs(delta) >= rule.minCliffsDelta
      : rule.direction === 'treatment-greater'
        ? delta >= rule.minCliffsDelta
        : delta <= -rule.minCliffsDelta;

  const ciExcludesNull =
    rule.direction === 'two-sided'
      ? boot.lower > 0 || boot.upper < 0
      : rule.direction === 'treatment-greater'
        ? boot.lower > 0
        : boot.upper < 0;

  if (protocolViolations.length > 0) {
    verdict = 'invalidated';
    rationale = `Protocol integrity failed: ${protocolViolations.join('; ')}.`;
  } else if (leakage.checked && leakage.violations.length > 0) {
    verdict = 'invalidated';
    rationale = `Held-out leakage detected: ${leakage.violations.join('; ')}.`;
  } else if (!complete) {
    verdict = 'inconclusive';
    rationale = 'Every output on both arms requires at least two valid ratings.';
  } else if (!meetsFloor) {
    verdict = 'inconclusive';
    rationale =
      `Inter-rater reliability (α=${round3(pooledAlpha)}) is below the pre-registered ` +
      `floor (${floor}); raters did not agree enough to adjudicate efficacy.`;
  } else if (directionOk && ciExcludesNull) {
    verdict = 'supported';
    rationale =
      `Cliff's delta=${round3(delta)} (${magnitude}) meets the pre-registered rule ` +
      `(|δ|≥${rule.minCliffsDelta}, ${rule.direction}) with a ${Math.round(rule.ciLevel * 100)}% ` +
      `bootstrap CI [${round3(boot.lower)}, ${round3(boot.upper)}] excluding the null.`;
  } else {
    verdict = 'not-supported';
    rationale =
      `Cliff's delta=${round3(delta)} (${magnitude}) does not meet the pre-registered rule ` +
      `(|δ|≥${rule.minCliffsDelta}, ${rule.direction}); CI [${round3(boot.lower)}, ` +
      `${round3(boot.upper)}]. Raters agreed (α=${round3(pooledAlpha)}) but the effect is insufficient.`;
  }

  const reportBody = {
    kind: 'mcop-efficacy-report' as const,
    schemaVersion: 1 as const,
    preRegistrationHash: sealed.preRegistrationHash,
    preRegisteredBeforeResults,
    verdict,
    rationale,
    reliability: {
      metric,
      floor,
      treatmentAlpha: round3(treatmentAlpha),
      controlAlpha: round3(controlAlpha),
      pooledAlpha: round3(pooledAlpha),
      meetsFloor,
    },
    effect: {
      cliffsDelta: round3(delta),
      magnitude,
      hodgesLehmannShift: round3(hl),
      bootstrap: {
        point: round3(boot.point),
        lower: round3(boot.lower),
        upper: round3(boot.upper),
        ciLevel: boot.ciLevel,
        resamples: boot.resamples,
        ...(rule.sampling ? { sampling: rule.sampling } : {}),
      },
      mannWhitney: { u: round3(mw.u), z: round3(mw.z), pValue: round3(mw.pValue) },
      treatmentMedian: round3(median(treatmentScores)),
      controlMedian: round3(median(controlScores)),
      n: { treatment: treatmentScores.length, control: controlScores.length, raters: raters.length },
    },
    leakage,
    generatedAt,
  };

  const reportMerkleRoot = canonicalDigest(reportBody);
  return { ...reportBody, reportMerkleRoot };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
