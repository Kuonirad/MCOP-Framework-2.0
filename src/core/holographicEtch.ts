import { ContextTensor, EtchRecord } from './types';
import { CircularBuffer } from './circularBuffer';
import { cosineWithMagnitudes, magnitude } from './vectorMath';
import { canonicalDigest } from './canonicalEncoding';
import {
  PositiveGrowthEvent,
  PositiveGrowthEventInput,
  PositiveImpactMetrics,
  PositiveResonanceAmplifier,
} from './positiveResonanceAmplifier';
import { failTriadSpan, finishTriadSpan, startTriadSpan } from './observability';
import type { EtchStorageBackend } from './etchBackend';
import type { LedgerClient } from '../ledger/ledgerClient';
import { createBackgroundLedgerForwarder } from '../ledger/asyncLedgerForwarder';

export interface HolographicEtchConfig {
  /**
   * Minimum cosine for equal-length unit vectors. Other vectors retain
   * the historical mean-product floor. Receipts always store mean product.
   */
  confidenceFloor?: number;
  /**
   * Emit an auditable record even when an etch is skipped. Defaults to true
   * so downstream replay can distinguish "we never saw this" from
   * "we saw this and rejected it".
   */
  auditLog?: boolean;
  /**
   * Maximum number of retained etches. The Etch Memory Guardian evicts the
   * oldest entries once this is exceeded. Previously unbounded.
   */
  maxEtches?: number;
  /**
   * Extra weight given to static-floor compliance in the adaptive score.
   * Higher = closer to the legacy static behaviour. Range [0, 1].
   */
  staticFloorWeight?: number;
  curiosityBonus?: number; // 2026-05-03 audit → v2.2.1 Phoenix-DNA
  flourishingAmplifier?: number;
  /** Optional append-only growth ledger for human-celebrated positive audit work. */
  growthLedger?: PositiveResonanceAmplifier | boolean;
  maxGrowthEvents?: number;
  humanCelebrationEnabled?: boolean;

  /**
   * Optional integration with the Hosted Provenance Ledger.
   * When provided, every accepted etch (and audit records if auditLog is true)
   * will also be forwarded to the ledger under the given tenantId.
   *
   * This gives organelle merges (and normal MCOP work) a unified,
   * externally verifiable provenance story.
   */
  ledgerClient?: LedgerClient;
  ledgerTenantId?: string;

  /**
   * If true and ledgerClient is provided, uses BackgroundLedgerForwarder
   * for non-blocking, retried, DLQ-backed forwarding.
   * Highly recommended for production organelle usage.
   */
  asyncLedgerForwarding?: boolean;

  /** Configuration passed to BackgroundLedgerForwarder */
  ledgerForwarderConfig?: import('../ledger/asyncLedgerForwarder').AsyncLedgerForwarderConfig;
}


export interface EudaimonicEtchSummary {
  flourishingScore: number;
  propagationHint: 'seed' | 'bloom' | 'radiate';
  positiveResonance: number;
}

export interface AdaptiveConfidenceBreakdown {
  alignment: number;
  magnitudeHealth: number;
  staticFloorMargin: number;
  recencyStability: number;
  score: number;
  accepted: boolean;
}

export class HolographicEtch {
  private readonly confidenceFloor: number;
  private readonly auditLog: boolean;
  private readonly staticFloorWeight: number;
  private readonly curiosityBonus: number;
  private readonly flourishingAmplifier: number;
  private readonly etches: CircularBuffer<EtchRecord>;
  private readonly audit: CircularBuffer<EtchRecord>;
  private readonly growthLedger?: PositiveResonanceAmplifier;
  private readonly storage?: EtchStorageBackend;
  private readonly ledgerForwarder?: import('../ledger/asyncLedgerForwarder').BackgroundLedgerForwarder;

  constructor(config: HolographicEtchConfig & { storage?: EtchStorageBackend } = {}) {
    this.confidenceFloor = config.confidenceFloor ?? 0.65; // 2026-05-03 audit → v2.2.1
    this.curiosityBonus = config.curiosityBonus ?? 0.15;
    this.flourishingAmplifier = clamp01(config.flourishingAmplifier ?? 0.2);
    this.auditLog = config.auditLog ?? true;
    this.staticFloorWeight = clamp01(config.staticFloorWeight ?? 0.4);
    const cap = config.maxEtches ?? 4096;
    this.etches = new CircularBuffer<EtchRecord>(cap);
    this.audit = new CircularBuffer<EtchRecord>(cap);
    this.growthLedger = config.growthLedger instanceof PositiveResonanceAmplifier
      ? config.growthLedger
      : config.growthLedger === true
        ? new PositiveResonanceAmplifier({
          maxEvents: config.maxGrowthEvents ?? cap,
          humanCelebrationEnabled: config.humanCelebrationEnabled,
        })
        : undefined;
    this.storage = config.storage;
    this.ledgerClient = config.ledgerClient;
    this.ledgerTenantId = config.ledgerTenantId;

    if (config.asyncLedgerForwarding && config.ledgerClient && config.ledgerTenantId) {
      this.ledgerForwarder = createBackgroundLedgerForwarder(config.ledgerClient, config.ledgerForwarderConfig);
    }

    // Hydrate from durable backend (critical for persisting organelle merges)
    if (this.storage) {
      const loaded = this.storage.loadRecentEtches?.(cap) ?? [];
      if (Array.isArray(loaded)) {
        for (const r of [...loaded].reverse()) {
          this.etches.push(r);
        }
      }
      const auditLoaded = this.storage.loadAudit?.(cap) ?? [];
      if (Array.isArray(auditLoaded)) {
        for (const r of [...auditLoaded].reverse()) {
          this.audit.push(r);
        }
      }
    }
  }

  private ledgerClient?: LedgerClient;
  private ledgerTenantId?: string;

  /**
   * Adaptive Confidence Engine — blends four factors into a single score in
   * [0, 1]:
   *   1. alignment: cosine similarity between context and synthesis,
   *   2. magnitudeHealth: penalizes vanishing vectors,
   *   3. staticFloorMargin: distance above the configured confidence floor,
   *   4. recencyStability: inverse of recent deltaWeight variance.
   * The blend is deterministic and exposed for calibration.
   */
  scoreConfidence(
    context: ContextTensor,
    synthesisVector: number[],
  ): AdaptiveConfidenceBreakdown {
    const span = startTriadSpan('mcop.triad.etch.score', {
      'mcop.tensor.context_dimensions': context.length,
      'mcop.tensor.synthesis_dimensions': synthesisVector.length,
    });
    try {
      const ctxMag = magnitude(context);
      const synMag = magnitude(synthesisVector);
      const alignment = Math.max(
        0,
        cosineWithMagnitudes(context, synthesisVector, ctxMag, synMag),
      );
      const magnitudeHealth = clamp01(Math.min(ctxMag, synMag));

      const signal = acceptanceSignal(context, synthesisVector, ctxMag, synMag);
      const staticFloorMargin = clamp01(signal - this.confidenceFloor + 1) / 2;

      const recencyStability = this.computeRecencyStability();

      const adaptiveWeight = 1 - this.staticFloorWeight;
      const adaptive =
        0.5 * alignment +
        0.2 * magnitudeHealth +
        0.3 * recencyStability;
      const score = clamp01(
        this.staticFloorWeight * staticFloorMargin + adaptiveWeight * adaptive,
      );
      const curiosity = this.curiosityBonus * 0.5; // stub → v2.2.1
      const finalScore = clamp01(score + curiosity);

      const accepted = Number.isFinite(signal) && signal >= this.confidenceFloor;

      finishTriadSpan(span, {
        'mcop.etch.score': finalScore,
        'mcop.etch.accepted': accepted,
      });
      return {
        alignment,
        magnitudeHealth,
        staticFloorMargin,
        recencyStability,
        score: finalScore,
        accepted,
      };
    } catch (error) {
      failTriadSpan(span, error);
      throw error;
    }
  }

  applyEtch(
    context: ContextTensor,
    synthesisVector: number[],
    note?: string,
  ): EtchRecord {
    const span = startTriadSpan('mcop.triad.etch.apply', {
      'mcop.tensor.context_dimensions': context.length,
      'mcop.tensor.synthesis_dimensions': synthesisVector.length,
      'mcop.etch.has_note': note !== undefined,
    });
    try {
      const signal = acceptanceSignal(context, synthesisVector);
      if (!Number.isFinite(signal) || !(signal >= this.confidenceFloor)) {
        const skipped: EtchRecord = {
          hash: '',
          deltaWeight: 0,
          note: 'skipped-low-confidence',
          timestamp: new Date().toISOString(),
        };
        // Audit trail: retain skip records on the dedicated audit ring so
        // downstream replay can distinguish "rejected" from "never seen"
        // without polluting committed-etch consumers.
        if (this.auditLog) this.audit.push(skipped);
        finishTriadSpan(span, {
          'mcop.etch.accepted': false,
          'mcop.etch.delta_weight': 0,
          'mcop.etch.memory_size': this.etches.size,
        });
        return skipped;
      }

      const normalizedDelta = computeNormalizedDelta(context, synthesisVector);
      const eudaimonic = this.scoreEudaimonicEtch(context, synthesisVector, normalizedDelta);
      const payload = { context, synthesisVector, normalizedDelta, note };
      // RFC 8785 canonical JSON: byte-identical with the Python parity etch.
      const hash = canonicalDigest(payload);
      const record: EtchRecord = {
        hash,
        deltaWeight: normalizedDelta,
        note,
        timestamp: new Date().toISOString(),
        flourishingScore: eudaimonic.flourishingScore,
        propagationHint: eudaimonic.propagationHint,
      };

      this.etches.push(record);
      if (this.auditLog) this.audit.push(record);

      // Write-through to durable backend (persists organelle etches across sessions)
      if (this.storage) {
        try {
          this.storage.appendEtch?.(record);
          if (this.auditLog) this.storage.appendAudit?.(record);
          // Growth events are handled by the amplifier itself if configured
        } catch (e) {
          console.warn?.('[HolographicEtch] storage append failed', e);
        }
      }

      // Unified provenance: forward to hosted LedgerService when configured
      if (this.ledgerClient && this.ledgerTenantId) {
        const etchRequest = {
          tenantId: this.ledgerTenantId,
          context: context.length > 0 ? context : [normalizedDelta],
          score: normalizedDelta,
          note,
          metadata: {
            source: 'holographic-etch',
            propagationHint: record.propagationHint,
            flourishingScore: record.flourishingScore,
            ...(record.metadata || {}),
          },
        };

        if (this.ledgerForwarder) {
          // Preferred production path: non-blocking with retry + DLQ
          this.ledgerForwarder.forward(etchRequest);
        } else {
          // Legacy direct call (still best-effort)
          this.ledgerClient.etch(etchRequest).catch((e: unknown) => {
            const msg = e instanceof Error ? e.message : String(e);
            console.warn?.('[HolographicEtch] ledger forward failed (non-fatal)', msg);
          });
        }
      }

      this.growthLedger?.recordGrowthEvent({
        domain: 'joy',
        title: note ?? 'holographic-etch-growth',
        positiveBuilding: 'Positive Building of EudaimonicEtch propagation metadata',
        resonanceDelta: eudaimonic.flourishingScore - 0.5,
        evidence: {
          etchHash: hash,
          propagationHint: eudaimonic.propagationHint,
          positiveResonance: eudaimonic.positiveResonance,
        },
      });
      finishTriadSpan(span, {
        'mcop.etch.accepted': true,
        'mcop.etch.delta_weight': normalizedDelta,
        'mcop.etch.memory_size': this.etches.size,
      });
      return record;
    } catch (error) {
      failTriadSpan(span, error);
      throw error;
    }
  }


  /**
   * EudaimonicEtch turns accepted confidence deltas into flourishing signals.
   * It preserves the canonical etch hash while adding non-hash metadata that
   * helps downstream schedulers propagate high-resonance, high-confidence traces.
   */
  scoreEudaimonicEtch(
    context: ContextTensor,
    synthesisVector: number[],
    normalizedDelta?: number,
  ): EudaimonicEtchSummary {
    const ctxMag = magnitude(context);
    const synMag = magnitude(synthesisVector);
    const positiveResonance = Math.max(
      0,
      cosineWithMagnitudes(context, synthesisVector, ctxMag, synMag),
    );
    const delta = normalizedDelta ?? computeNormalizedDelta(context, synthesisVector);
    const base = clamp01(Math.max(0, delta));
    const flourishingScore = clamp01(
      base * (1 + this.flourishingAmplifier * positiveResonance) +
        this.curiosityBonus * 0.1,
    );
    const propagationHint = flourishingScore >= 0.9
      ? 'radiate'
      : flourishingScore >= 0.5
        ? 'bloom'
        : 'seed';
    return { flourishingScore, propagationHint, positiveResonance };
  }

  recent(limit = 5): EtchRecord[] {
    return this.etches.recent(limit);
  }

  /**
   * Audit Trail: combined view of committed and skipped etches, newest first.
   * Consumers can filter on `record.hash === ''` to identify rejections.
   */
  recentAudit(limit = 5): EtchRecord[] {
    return this.audit.recent(limit);
  }


  recordPositiveGrowthEvent(input: PositiveGrowthEventInput): PositiveGrowthEvent | undefined {
    return this.growthLedger?.recordGrowthEvent(input);
  }

  recentPositiveGrowth(limit = 8): PositiveGrowthEvent[] {
    return this.growthLedger?.recentGrowthEvents(limit) ?? [];
  }

  getPositiveImpactMetrics(): PositiveImpactMetrics | undefined {
    return this.growthLedger?.getPositiveImpactMetrics();
  }

  /** Memory Guardian: current fill statistics, for dashboards/alerts. */
  getMemoryStats(): {
    size: number;
    capacity: number;
    lifetimePushes: number;
    utilizationPct: number;
  } {
    return {
      size: this.etches.size,
      capacity: this.etches.capacity,
      lifetimePushes: this.etches.lifetimePushes,
      utilizationPct: Math.round(
        (this.etches.size / this.etches.capacity) * 1000,
      ) / 10,
    };
  }

  private computeRecencyStability(): number {
    const recent = this.etches.recent(16);
    if (recent.length < 2) return 1;
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    for (const r of recent) {
      if (r.hash === '') continue; // skipped records excluded from stability
      sum += r.deltaWeight;
      sumSq += r.deltaWeight * r.deltaWeight;
      count++;
    }
    if (count < 2) return 1;
    const mean = sum / count;
    const variance = Math.max(0, sumSq / count - mean * mean);
    return clamp01(1 - Math.min(1, Math.sqrt(variance)));
  }
}

// A unit pair's mean product is bounded by 1 / dimension. Calibrate the
// decision separately so old ledger payloads and replay hashes stay stable.
function acceptanceSignal(
  a: ContextTensor,
  b: number[],
  normA = magnitude(a),
  normB = magnitude(b),
): number {
  if (a.length !== b.length || !Number.isFinite(normA) || !Number.isFinite(normB)
      || normA === 0 || normB === 0) return Number.NEGATIVE_INFINITY;
  if (Math.abs(normA - 1) <= 1e-6 && Math.abs(normB - 1) <= 1e-6) {
    const similarity = cosineWithMagnitudes(a, b, normA, normB);
    return Math.max(-1, Math.min(1, similarity));
  }
  return computeNormalizedDelta(a, b);
}

function computeNormalizedDelta(context: ContextTensor, synthesisVector: number[]): number {
  const minLen = Math.min(context.length, synthesisVector.length);
  let deltaWeight = 0;
  for (let i = 0; i < minLen; i++) {
    deltaWeight += context[i] * synthesisVector[i];
  }
  return deltaWeight / (minLen || 1);
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}
