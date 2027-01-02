/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HolographicEtch, NovaNeoEncoder, StigmergyV5, SynthesisProvenanceTracer } from '../core';
import { HolographicEtch as PackageEtch } from '../../packages/core/src/holographicEtch';
import { FileEtchBackend, InMemoryEtchBackend } from '../core/etchBackend';

describe.each([HolographicEtch, PackageEtch])('rejected Etch audit', (Etch) => {
  it('retains signed deltas and the score at rejection time without altering committed history', () => {
    const ledger = new Etch({ confidenceFloor: 0.5, maxEtches: 2 });
    const accepted = [ledger.applyEtch([1], [0.5]), ledger.applyEtch([1], [1])];
    const before = ledger.getMemoryStats();
    const rejected = [0, -0.25, 0.499].map(delta => {
      const confidence = ledger.scoreConfidence([1], [delta]);
      expect(confidence.accepted).toBe(false);
      const row = ledger.applyEtch([1], [delta]);
      expect(row).toMatchObject({
        hash: '', status: 'SKIPPED_ETCh', reason: 'skipped-low-confidence',
        deltaWeight: delta, confidenceFloor: 0.5, confidenceScore: confidence.score,
      });
      expect(Object.isFrozen(row)).toBe(true);
      return row;
    });
    expect(ledger.recentAudit()).toEqual([rejected[2], rejected[1]]);
    expect(ledger.recent()).toEqual(accepted.reverse());
    expect(ledger.getMemoryStats()).toEqual(before);
  });

  it('never serializes non-finite values as a decision', () => {
    expect(() => new Etch({ confidenceFloor: NaN })).toThrow(/finite/);
    const ledger = new Etch();
    expect(() => ledger.applyEtch([-Infinity], [1])).toThrow(/finite/);
    expect(ledger.recentAudit()).toEqual([]);
  });
});

it('seals rejection evidence, replays deterministically and detects a changed score', () => {
  function run() {
    const ledger = new HolographicEtch();
    const tracer = new SynthesisProvenanceTracer(
      new NovaNeoEncoder({ dimensions: 8, normalize: true }), new StigmergyV5(), ledger,
    );
    const result = tracer.synthesize('below threshold');
    const row = ledger.recentAudit()[0];
    expect(result.etchHash).toBe('');
    expect(result.etchDelta).toBeCloseTo(1 / 8);
    expect(result.events[2].details).toMatchObject({
      status: 'SKIPPED_ETCh', reason: 'skipped-low-confidence',
      confidenceScore: row.confidenceScore, confidenceFloor: 0.65, deltaWeight: row.deltaWeight,
    });
    expect(tracer.verify()).toEqual({ ok: true });
    return { tracer, result };
  }
  const { tracer, result } = run();
  expect(result.root).toBe(run().result.root);
  result.events[2].details.confidenceScore = 0;
  expect(tracer.verify()).toEqual({ ok: false, brokenAt: 2 });
});

it('persists skipped rows across restarts and snapshot restore in their original order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcop-etch-'));
  try {
    const storage = new FileEtchBackend(join(dir, 'ledger'), { audit: true });
    const ledger = new HolographicEtch({ storage });
    const rows = [0.12, 1, -0.25].map(x => ledger.applyEtch([1], [x])).reverse();
    const snapshot = storage.createSnapshot();
    expect(snapshot.audit).toEqual(rows);
    expect(snapshot.etches).toEqual([rows[1]]);
    const commitsOnly = new FileEtchBackend(join(dir, 'commits'));
    const prior = new HolographicEtch({ storage: commitsOnly }).applyEtch([1], [0.8]);
    expect(() => commitsOnly.restoreFromSnapshot(snapshot)).toThrow(/Enable audit storage/);
    expect(commitsOnly.loadRecentEtches(3)).toEqual([prior]);
    expect(() => storage.restoreFromSnapshot({ ...snapshot, etches: rows })).toThrow(/Invalid etch/);
    for (const patch of [{ confidenceFloor: -1 }, { confidenceScore: 2 }, { reason: undefined }, { hash: rows[1].hash }]) {
      const audit = [{ ...rows[0], ...patch }];
      expect(() => storage.restoreFromSnapshot({ ...snapshot, audit })).toThrow(/Invalid Etch audit/);
    }
    expect(storage.loadAudit(3)).toEqual(rows);
    storage.restoreFromSnapshot(snapshot);
    const restored = new HolographicEtch({ storage });
    expect(restored.recentAudit()).toEqual(rows);
    expect(restored.recent()).toEqual([rows[1]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('returns the decision with logging disabled without writing or hydrating audit history', () => {
  const storage = new InMemoryEtchBackend();
  new HolographicEtch({ storage }).applyEtch([1], [0.25]);
  const ledger = new HolographicEtch({ storage, auditLog: false });
  expect(ledger.applyEtch([1], [-0.75]).deltaWeight).toBe(-0.75);
  expect(ledger.recentAudit()).toEqual([]);
  expect(storage.loadAudit(5)).toHaveLength(1);
  expect(storage.loadRecentEtches(5)).toEqual([]);
});
