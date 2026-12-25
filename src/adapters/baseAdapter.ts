/**
 * BaseAdapter — abstract scaffolding that wires the MCOP triad
 * (NOVA-NEO Encoder, Stigmergy v5, Holographic Etch) plus the dialectical
 * synthesizer into a uniform pipeline. Concrete adapters subclass this and
 * implement `callPlatform` to dispatch the refined prompt to a vendor SDK.
 *
 * The pipeline is deterministic and side-effect-free outside of the
 * `callPlatform` hook, which makes it trivial to unit-test adapters
 * without mocking the entire MCOP stack.
 */

import crypto from 'crypto';
import { authorizeDispatch, consequentialMode, snapshot, type ActionPolicy } from './consequential';

import { HolographicEtch } from '../core/holographicEtch';
import { attachAcceleratorProvenance, CPUFallback, type Accelerator } from '../hardware';
import type { CUDAHardwareLayer } from '../hardware/CUDAHardwareLayer';
import { NovaNeoEncoder } from '../core/novaNeoEncoder';
import { StigmergyV5 } from '../core/stigmergyV5';
import type {
  ContextTensor,
  PheromoneTrace,
  ResonanceResult,
} from '../core/types';
import { DialecticalSynthesizer } from './dialecticalSynthesizer';
import {
  AdapterCapabilities,
  AdapterRequest,
  AdapterResponse,
  HumanVetoError,
  IDialecticalSynthesizer,
  IMCOPAdapter,
  ProvenanceMetadata,
} from './types';

export interface BaseAdapterDeps {
  /** Set by the deployment. Providing a policy always enables enforcement. */
  consequential?: boolean;
  actionPolicy?: ActionPolicy;
  encoder: NovaNeoEncoder;
  stigmergy: StigmergyV5;
  etch: HolographicEtch;
  dialectical?: IDialecticalSynthesizer;
  accelerator?: Accelerator;
  /**
   * Φ4 wiring slot for the in-process op-sharded CUDA layer.
   *
   * When supplied AND `enableCUDA` is set on the layer, the
   * holographic-write Merkle leaf is enriched with the layer's
   * `requestedDevice` and `<verifiedProvider>/<streamMode>`
   * substrate-lineage tag — analogous to PR #633's wiring of the
   * microservice provider, but specific to the in-process layer's
   * verifiedDevice gate.
   *
   * Provenance-only — this slot does NOT call `accelerate()`, so
   * adapters opt in without dragging the optional `onnxruntime-node`
   * peer into the dispatch path. Default `undefined` (no behaviour
   * change vs. Φ3).
   */
  cudaLayer?: CUDAHardwareLayer;
}

export interface PreparedDispatch {
  refinedPrompt: string;
  tensor: ContextTensor;
  resonance: ResonanceResult;
  trace: PheromoneTrace;
  etchHash: string;
  etchDelta: number;
  provenance: ProvenanceMetadata;
}

export abstract class BaseAdapter<
  TRequest extends AdapterRequest = AdapterRequest,
  TResult = unknown,
> implements IMCOPAdapter<TRequest, TResult>
{
  protected readonly encoder: NovaNeoEncoder;
  protected readonly stigmergy: StigmergyV5;
  protected readonly etch: HolographicEtch;
  protected readonly dialectical: IDialecticalSynthesizer;
  protected readonly accelerator: Accelerator;
  protected readonly cudaLayer: CUDAHardwareLayer | undefined;

  private readonly actionPolicy?: ActionPolicy;

  constructor(deps: BaseAdapterDeps) {
    this.actionPolicy = deps.actionPolicy;
    if ((deps.consequential || consequentialMode()) && !this.actionPolicy) {
      throw new Error('Consequential deployment requires an action policy');
    }
    this.encoder = deps.encoder;
    this.stigmergy = deps.stigmergy;
    this.etch = deps.etch;
    this.dialectical = deps.dialectical ?? new DialecticalSynthesizer();
    this.accelerator = deps.accelerator ?? new CPUFallback();
    this.cudaLayer = deps.cudaLayer;
  }

  /** Concrete adapters return their platform metadata. */
  abstract getCapabilities(): Promise<AdapterCapabilities>;

  /**
   * Concrete adapters dispatch the refined prompt to the vendor SDK and
   * return the platform-native payload. The framework wraps this call in
   * provenance + etch handling.
   */
  protected abstract callPlatform(
    dispatch: PreparedDispatch,
    request: TRequest,
  ): Promise<TResult>;

  /**
   * Default platform identifier exposed in provenance metadata. Override
   * when the platform name differs from the class name.
   */
  protected platformName(): string {
    return this.constructor.name;
  }

  async generate(input: TRequest): Promise<AdapterResponse<TResult>> {
    if (consequentialMode() && !this.actionPolicy) {
      throw new Error('Consequential deployment requires an action policy');
    }
    const request = this.actionPolicy ? snapshot(input) : input;
    if (request.humanFeedback?.veto) throw new HumanVetoError();
    const prepared = this.prepare(request);
    const dispatch = this.actionPolicy ? snapshot(prepared) : prepared;
    const actionReceipt = this.actionPolicy
      ? await authorizeDispatch(this.actionPolicy, this.platformName(), request, dispatch)
      : undefined;
    const result = await this.callPlatform(dispatch, request);
    return {
      result,
      merkleRoot: dispatch.etchHash,
      ...(actionReceipt ? { actionReceipt } : {}),
      provenance: dispatch.provenance,
    };
  }

  /**
   * Run the deterministic MCOP pipeline (encode → resonance → dialectical
   * synthesis → etch) without dispatching to any platform. Useful for
   * dry-runs, capability negotiation, and unit tests.
   */
  prepare(input: TRequest): PreparedDispatch {
    if (typeof input.prompt !== 'string' || input.prompt.length === 0) {
      throw new Error(`${this.platformName()}: prompt must be a non-empty string`);
    }

    const tensor = this.encoder.encode(input.prompt);
    const tensorHash = hashTensor(tensor);

    const styleAnchor = input.styleContext ?? tensor;

    // Step 1: query resonance against PRIOR traces. Recording happens
    // after the dispatch so the current call never self-resonates.
    const resonance = this.stigmergy.getResonance(tensor);

    // Step 2: dialectical refinement (human-in-the-loop).
    const refinedPrompt = this.dialectical.synthesize(
      input.prompt,
      resonance,
      input.humanFeedback,
    );

    // Step 3: etch the rank-1 confidence delta — provenance for replay.
    const etchNote = `${this.platformName()}:${input.domain ?? 'generic'}`;
    const etchRecord = this.etch.applyEtch(tensor, styleAnchor, etchNote);

    // Step 4: record the trace so future calls can resonate against it.
    // When the caller supplied a planner-produced action sequence, we
    // surface it verbatim in the trace metadata so the planning trace
    // and the dispatch trace share a single Merkle-auditable record.
    const traceMetadata = {
      ...(input.metadata ?? {}),
      platform: this.platformName(),
      domain: input.domain ?? 'generic',
      device: this.accelerator.device,
      acceleratorMode: this.accelerator.mode,
      ...(input.entropyTarget !== undefined
        ? { entropyTarget: input.entropyTarget }
        : {}),
      ...(input.plannedSequence !== undefined
        ? { plannedSequence: [...input.plannedSequence] }
        : {}),
    };
    const trace = this.stigmergy.recordTrace(
      tensor,
      styleAnchor,
      traceMetadata,
    );

    // Φ4 + Φ5 wiring: when the in-process CUDA layer is supplied,
    // surface its `requestedDevice` + `<device>/<streamMode>`
    // substrate-lineage hint on the holographic-write leaf so
    // MetaTuner can revive on the exact stream-allocation regime that
    // produced the leaf. Φ5 additionally seals `resolvedFrom` —
    // *why* the layer was on/off (auto-probe vs explicit override)
    // — even when disabled, so substrate-conditional revival can
    // distinguish a CPU-only auto-not-capable host from an explicit
    // shutoff. Default `undefined` keeps the leaf shape byte-identical
    // to Φ3 when `cudaLayer` is unsupplied.
    const cudaProvenance = this.cudaLayer
      ? this.cudaLayer.enableCUDA
        ? {
            requestedDevice: this.cudaLayer.device,
            substrateLineage: `${this.cudaLayer.device}/${this.cudaLayer.streams}`,
            resolvedFrom: this.cudaLayer.resolvedFrom,
          }
        : { resolvedFrom: this.cudaLayer.resolvedFrom }
      : {};

    const acceleratorSeal = attachAcceleratorProvenance(
      { tensorHash, traceHash: trace.hash, etchHash: etchRecord.hash },
      {
        op: 'holographic-write',
        mode: this.accelerator.mode,
        device: this.accelerator.device,
        provider: `${this.platformName()}Adapter`,
        fallback: this.accelerator.mode === 'cpu',
        fallbackReason: this.accelerator.mode === 'cpu' ? 'default synchronous CPU path' : undefined,
        ...cudaProvenance,
      },
    );

    const provenance: ProvenanceMetadata = {
      tensorHash,
      traceId: trace.id,
      traceHash: trace.hash,
      resonanceScore: resonance.score,
      etchHash: etchRecord.hash,
      etchDelta: etchRecord.deltaWeight,
      refinedPrompt,
      device: this.accelerator.device,
      accelerator: acceleratorSeal._provenance,
      timestamp: new Date().toISOString(),
    };

    return {
      refinedPrompt,
      tensor,
      resonance,
      trace,
      etchHash: etchRecord.hash,
      etchDelta: etchRecord.deltaWeight,
      provenance,
    };
  }
}

function hashTensor(tensor: ContextTensor): string {
  const buf = Buffer.from(new Float64Array(tensor).buffer);
  return crypto.createHash('sha256').update(buf).digest('hex');
}
