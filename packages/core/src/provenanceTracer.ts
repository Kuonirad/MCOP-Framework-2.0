import { validEtchDecision } from './etchDecision';
import { createHash } from 'node:crypto';
import { ContextTensor } from './types';
import { canonicalDigest } from './canonicalEncoding';
import { NovaNeoEncoder } from './novaNeoEncoder';
import { StigmergyV5 } from './stigmergyV5';
import { HolographicEtch } from './holographicEtch';

/**
 * Seal id for a synthesis provenance event. v1 hashed the wall-clock
 * timestamp, so those roots were unique per run. v2 seals the stage, the
 * logical index, and the details, and leaves the clock as metadata.
 *
 * This is a breaking change for roots issued by `SynthesisProvenanceTracer`
 * before v2. Those roots cannot be reproduced by re-running the step. Re-issue
 * them. Receipts that hash an explicit Stigmergy trace id (including the
 * plugin decision-log receipt) do not use this seal and are unchanged.
 */
export const PROVENANCE_EVENT_SEAL = 'mcop-provenance-event/2' as const;

/**
 * Full Synthesis Provenance Tracer — composes the MCOP triad and emits a
 * Merkle-chained audit trail for every synthesis. Each event hash covers the
 * previous root, so any tampering invalidates every subsequent entry.
 */
export interface ProvenanceEvent {
  seal: typeof PROVENANCE_EVENT_SEAL;
  stage: 'encode' | 'trace' | 'etch' | 'synthesize';
  /** Monotonic index in this tracer, starting at 0. Part of the seal. */
  index: number;
  /**
   * Wall-clock observation time. Not part of the seal: the same input, config,
   * and prior state share a root when this string differs.
   */
  timestamp: string;
  hash: string;
  parentHash?: string;
  details: Record<string, unknown>;
}

export interface SynthesisResult {
  input: string;
  tensor: ContextTensor;
  entropy: number;
  resonance: { score: number; traceId?: string };
  etchHash: string;
  etchDelta: number;
  events: ProvenanceEvent[];
  root: string;
}

export class SynthesisProvenanceTracer {
  private events: ProvenanceEvent[] = [];

  constructor(
    private readonly encoder: NovaNeoEncoder,
    private readonly stigmergy: StigmergyV5,
    private readonly etch: HolographicEtch,
  ) {}

  /** Run the triad on `input` and return a provenance-tracked synthesis. */
  synthesize(input: string, metadata?: Record<string, unknown>): SynthesisResult {
    const tensor = this.encoder.encode(input);
    const entropy = this.encoder.estimateEntropy(tensor);
    const encodeEvt = this.append('encode', {
      inputHash: sha256(input).slice(0, 16),
      dimensions: tensor.length,
      entropy,
    });

    const trace = this.stigmergy.recordTrace(tensor, tensor, metadata);
    const resonance = this.stigmergy.getResonance(tensor);
    const traceEvt = this.append('trace', {
      traceId: trace.id,
      resonance: resonance.score,
      merkleRoot: this.stigmergy.getMerkleRoot(),
    });

    const etchRecord = this.etch.applyEtch(tensor, tensor, metadata?.note as string | undefined);
    const etchEvt = this.append('etch', {
      etchHash: etchRecord.hash,
      deltaWeight: etchRecord.deltaWeight,
      note: etchRecord.note,
      ...(etchRecord.status && {
        status: etchRecord.status,
        reason: etchRecord.reason,
        confidenceScore: etchRecord.confidenceScore,
        confidenceFloor: etchRecord.confidenceFloor,
      }),
    });

    const synthEvt = this.append('synthesize', {
      encodeHash: encodeEvt.hash,
      traceHash: traceEvt.hash,
      etchHash: etchEvt.hash,
    });

    return {
      input,
      tensor,
      entropy,
      resonance: { score: resonance.score, traceId: resonance.trace?.id },
      etchHash: etchRecord.hash,
      etchDelta: etchRecord.deltaWeight,
      events: [encodeEvt, traceEvt, etchEvt, synthEvt],
      root: synthEvt.hash,
    };
  }

  /** Merkle root of all events seen so far, or `undefined` when empty. */
  getRoot(): string | undefined {
    return this.events.at(-1)?.hash;
  }

  /** Verify that every stored event links to its recorded parent. */
  verify(): { ok: true } | { ok: false; brokenAt: number } {
    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      const expectedParent = i === 0 ? undefined : this.events[i - 1].hash;
      if (ev.parentHash !== expectedParent) return { ok: false, brokenAt: i };
      if (ev.seal !== PROVENANCE_EVENT_SEAL || ev.index !== i) return { ok: false, brokenAt: i };
      if (ev.stage === 'etch' && !validEtchDecision(ev.details.etchHash, ev.details)) {
        return { ok: false, brokenAt: i };
      }
      const recomputed = provenanceEventHash(
        { stage: ev.stage, index: ev.index, details: ev.details },
        ev.parentHash,
      );
      if (recomputed !== ev.hash) return { ok: false, brokenAt: i };
    }
    return { ok: true };
  }

  /** Snapshot of the event log for external inspection (e.g. dashboards). */
  getEvents(): ProvenanceEvent[] {
    return this.events.slice();
  }

  private append(stage: ProvenanceEvent['stage'], details: Record<string, unknown>): ProvenanceEvent {
    const parentHash = this.events.at(-1)?.hash;
    const index = this.events.length;
    const timestamp = new Date().toISOString();
    const hash = provenanceEventHash({ stage, index, details }, parentHash);
    const event: ProvenanceEvent = {
      seal: PROVENANCE_EVENT_SEAL,
      stage,
      index,
      timestamp,
      hash,
      parentHash,
      details,
    };
    this.events.push(event);
    return event;
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function merkleHash(payload: unknown, parentHash?: string): string {
  // RFC 8785 canonical JSON: see `canonicalEncoding.ts` for rationale.
  return canonicalDigest({ payload, parentHash: parentHash ?? null });
}

function provenanceEventHash(
  event: { stage: ProvenanceEvent['stage']; index: number; details: Record<string, unknown> },
  parentHash?: string,
): string {
  return merkleHash(
    {
      seal: PROVENANCE_EVENT_SEAL,
      stage: event.stage,
      index: event.index,
      details: event.details,
    },
    parentHash,
  );
}
