import type { EvolutionAssessment, EvolutionGate } from '../efficacy/evolutionGate';
import { consequentialMode } from './actionGuard';
import { snapshot } from './snapshot';
import { normalizeInPlace } from './vectorMath';
import { HolographicEtch } from './holographicEtch';
import { StigmergyV5 } from './stigmergyV5';
import { ContextTensor, EtchRecord, PheromoneTrace } from './types';
import { canonicalDigest } from './canonicalEncoding';
import { attachAcceleratorProvenance, CPUFallback, type Accelerator } from '../hardware';
import { trimTrailingSlashes } from '../utils/urlSafety';

export type ExplorationSchedule = 'linear' | 'exponential' | 'adaptive';

/**
 * NOVA-EVOLVE genome. The numeric knobs are continuous in [0, 1] (or
 * small bounded integer ranges); the schedule is categorical.
 *
 * v2.4: `homeostasis` joins as the second "edge-of-chaos" control
 * surface paired with `mutationTemperature`. When a
 * {@link ProteomeOrchestrator} is wired into
 * {@link NovaEvolveTunerDeps.proteome}, mutations to either knob are
 * applied to the proteome on the same tick they are accepted, so the
 * Lamarckian lineage of homeostasis ↔ mutationTemperature ↔ ARC-AGI-3
 * solve-rate stays auditable.
 */
export interface NovaEvolveConfig {
  mutationTemperature: number;
  noveltyPressure: number;
  maxVariants: number;
  recallTopK: number;
  entropyThreshold: number;
  confidenceDecay: number;
  explorationSchedule: ExplorationSchedule;
  /**
   * v2.4 proteome knob — pull-back strength toward the energy
   * equilibrium. Range `[0, 1]`. Paired with `mutationTemperature`
   * for edge-of-chaos control over the proteome substrate. When no
   * proteome is wired into the tuner this still mutates normally;
   * downstream consumers can read it via {@link getCurrentConfig}.
   */
  homeostasis: number;
}

export interface NovaEvolveTaskResult {
  accuracy?: number;
  novelty?: number;
  noveltyScore?: number;
  latencyMs?: number;
  entropy?: number;
  confidence?: number;
  merkleRoot?: string;
}

export type NumericNovaEvolveKnob = Exclude<keyof NovaEvolveConfig, 'explorationSchedule'>;

export interface NovaEvolveMetaProposal {
  knob: keyof NovaEvolveConfig;
  delta?: number;
  value?: NovaEvolveConfig[keyof NovaEvolveConfig];
  rationale: string;
}

export interface NovaEvolveMetaTuneContext {
  currentConfig: NovaEvolveConfig;
  recentResults: NovaEvolveTaskResult[];
  recentTraces: PheromoneTrace[];
  recentEtches: EtchRecord[];
  currentMetaDepth: number;
}

export interface NovaEvolveMetaDecision {
  accepted: boolean;
  oldConfig: NovaEvolveConfig;
  newConfig: NovaEvolveConfig;
  proposal: NovaEvolveMetaProposal;
  /** Synthetic diagnostic only when a promotion gate is installed. */
  projectedGain: number;
  assessment?: EvolutionAssessment;
  metaMerkleRoot: string;
  rationale: string;
  depth: number;
  traceHash?: string;
  etchHash?: string;
  timestamp: string;
  device: string;
  accelerator?: import('../hardware').AcceleratorProvenance;
}

export interface NovaEvolveTunerOptions {
  metaTuneInterval?: number;
  projectedGainThreshold?: number;
  maxMetaDepth?: number;
  dryRunHorizon?: number;
  metaMutationTemperature?: number;
  maxDelta?: number;
  proposalGenerator?: (
    context: NovaEvolveMetaTuneContext,
  ) => Promise<NovaEvolveMetaProposal | string> | NovaEvolveMetaProposal | string;
  now?: () => Date;
}

/**
 * Minimal surface the tuner needs from a {@link ProteomeOrchestrator}.
 * The v2.4 tuner can drive a proteome's edge-of-chaos knobs in
 * lock-step with the genome, but we keep the structural dependency
 * loose so that test doubles, mocks, or future substrate variants
 * (e.g. a metabolome layer) can plug in by exposing the same minimal
 * setters.
 */
export interface ProteomeKnobSurface {
  homeostasis: number;
  mutationTemperature: number;
}

export interface NovaEvolveTunerDeps {
  /** Host-only. Either this flag or MCOP_CONSEQUENTIAL requires a promotion gate. */
  consequential?: boolean;
  promotion?: EvolutionGate;
  stigmergy: StigmergyV5;
  etch: HolographicEtch;
  accelerator?: Accelerator;
  /**
   * v2.4 hook — optional proteome (or any object exposing
   * `homeostasis` + `mutationTemperature`). When provided, accepted
   * mutations to either knob are mirrored on the proteome *before*
   * the next external step, so the substrate experiences the new
   * regime within the same MetaTuner tick.
   *
   * Default `undefined` — preserves v2.3 behaviour byte-for-byte; the
   * `homeostasis` knob still mutates inside the genome but is not
   * applied to any external substrate.
   */
  proteome?: ProteomeKnobSurface;
}

export interface NovaEvolveLLMProposalClient {
  completeJson(prompt: string): Promise<string> | string;
}

export interface OpenAICompatibleProposalClientConfig {
  apiKey?: string;
  baseUrl?: string;
  model: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  systemPrompt?: string;
}

export const DEFAULT_NOVA_EVOLVE_CONFIG: NovaEvolveConfig = Object.freeze({
  mutationTemperature: 0.85,
  noveltyPressure: 0.45,
  maxVariants: 5,
  recallTopK: 6,
  entropyThreshold: 0.68,
  confidenceDecay: 0.92,
  explorationSchedule: 'linear',
  homeostasis: 0.5,
});

const NUMERIC_KNOBS: ReadonlySet<keyof NovaEvolveConfig> = new Set([
  'mutationTemperature',
  'noveltyPressure',
  'maxVariants',
  'recallTopK',
  'entropyThreshold',
  'confidenceDecay',
  'homeostasis',
]);
const SCHEDULES: ReadonlySet<ExplorationSchedule> = new Set(['linear', 'exponential', 'adaptive']);

export function createLLMProposalGenerator(
  client: NovaEvolveLLMProposalClient,
): NonNullable<NovaEvolveTunerOptions['proposalGenerator']> {
  return async (context) => {
    const raw = await client.completeJson(JSON.stringify({
      task: 'NOVA-EVOLVE mutation oracle',
      instructions: [
        'Return strict JSON only.',
        'Choose exactly one knob from the currentConfig keys.',
        'For numeric knobs, return { "knob": string, "delta": number, "rationale": string }.',
        'For explorationSchedule, return { "knob": "explorationSchedule", "value": "linear|exponential|adaptive", "rationale": string }.',
      ],
      currentConfig: context.currentConfig,
      recentResults: context.recentResults,
      recentTraceCount: context.recentTraces.length,
      recentEtchCount: context.recentEtches.length,
      currentMetaDepth: context.currentMetaDepth,
    }));
    return JSON.parse(raw) as NovaEvolveMetaProposal;
  };
}

export function createOpenAICompatibleProposalClient(
  config: OpenAICompatibleProposalClientConfig,
): NovaEvolveLLMProposalClient {
  const apiKey = config.apiKey ?? (typeof process !== 'undefined' ? process.env?.OPENAI_API_KEY : undefined);
  if (!apiKey || apiKey.trim().length === 0) {
    throw new Error('createOpenAICompatibleProposalClient: missing OPENAI_API_KEY - pass apiKey explicitly or set the environment variable.');
  }
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('createOpenAICompatibleProposalClient: no fetch implementation available.');
  }
  const baseUrl = trimTrailingSlashes(config.baseUrl ?? 'https://api.openai.com/v1');
  const timeoutMs = config.timeoutMs ?? 60_000;
  const systemPrompt = config.systemPrompt ?? 'You are a NOVA-EVOLVE mutation oracle. Return strict JSON only.';

  return {
    async completeJson(prompt: string) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: config.model,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: prompt },
            ],
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const detail = await safeReadText(response);
          throw new Error(`NOVA-EVOLVE proposal request failed: ${response.status} ${response.statusText}${detail ? ` - ${detail}` : ''}`);
        }
        const json = await response.json() as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        const content = json.choices?.[0]?.message?.content;
        if (!content) throw new Error('NOVA-EVOLVE proposal response contained no JSON content.');
        return content;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * NOVA-EVOLVE self-tuner.
 *
 * The tuner treats a NOVA-EVOLVE hyperparameter vector as an auditable genome:
 * every interval it proposes exactly one mutation, projects the gain against
 * recent Stigmergy/Holographic context, and records the meta-decision as a
 * Merkle-linked trace before optionally adopting the candidate config.
 */
export class NovaEvolveTuner {
  private config: NovaEvolveConfig;
  private inFlight = false;
  private readonly promotion?: EvolutionGate;
  private readonly guarded: boolean;
  private taskCount = 0;
  private metaDepth = 0;
  private metaRoot: string | undefined;
  private readonly decisions: NovaEvolveMetaDecision[] = [];
  private readonly metaTuneInterval: number;
  private readonly projectedGainThreshold: number;
  private readonly maxMetaDepth: number;
  private readonly dryRunHorizon: number;
  private readonly metaMutationTemperature: number;
  private readonly maxDelta: number;
  private readonly proposalGenerator?: NovaEvolveTunerOptions['proposalGenerator'];
  private readonly now: () => Date;
  private readonly accelerator: Accelerator;

  constructor(
    private readonly deps: NovaEvolveTunerDeps,
    initialConfig: Partial<NovaEvolveConfig> = {},
    options: NovaEvolveTunerOptions = {},
  ) {
    this.deps = { ...deps };
    this.promotion = deps.promotion;
    this.guarded = consequentialMode() || !!deps.consequential || !!this.promotion;
    this.config = normalizeConfig({ ...DEFAULT_NOVA_EVOLVE_CONFIG, ...initialConfig });
    this.metaTuneInterval = Math.max(1, Math.floor(options.metaTuneInterval ?? 5));
    this.projectedGainThreshold = clamp01(options.projectedGainThreshold ?? 0.04);
    this.maxMetaDepth = Math.max(0, Math.floor(options.maxMetaDepth ?? 2));
    this.dryRunHorizon = Math.max(1, Math.floor(options.dryRunHorizon ?? 4));
    this.metaMutationTemperature = clamp01(options.metaMutationTemperature ?? 0.65);
    this.maxDelta = clamp(options.maxDelta ?? 0.08, 0.001, 1);
    this.proposalGenerator = options.proposalGenerator;
    this.now = options.now ?? (() => new Date());
    this.accelerator = deps.accelerator ?? new CPUFallback();
    this.assertBaseline();
    if (!this.guarded) this.applyKnobsToProteome();
  }

  private assertBaseline(): void {
    if (!consequentialMode() && !this.guarded) return;
    if (!this.promotion) throw new Error('Consequential tuning requires an EvolutionGate');
    const p = this.deps.proteome;
    if (p && (p.homeostasis !== this.config.homeostasis ||
        p.mutationTemperature !== this.config.mutationTemperature)) {
      throw new Error('Proteome no longer matches the evolution baseline');
    }
  }

  async maybeMetaTune(recentResults: NovaEvolveTaskResult[] = []): Promise<NovaEvolveMetaDecision | null> {
    if (this.inFlight) return null;
    this.assertBaseline();
    this.taskCount += 1;
    if (this.taskCount % this.metaTuneInterval !== 0) return null;
    this.inFlight = true;
    try {
      return await this.tune(recentResults);
    } finally {
      this.inFlight = false;
    }
  }

  private async tune(recentResults: NovaEvolveTaskResult[]): Promise<NovaEvolveMetaDecision> {
    const recentTraces = this.deps.stigmergy.getRecent(12);
    const recentEtches = this.deps.etch.recent(8);
    const context: NovaEvolveMetaTuneContext = snapshot({
      currentConfig: this.getCurrentConfig(),
      recentResults: recentResults.slice(-8),
      recentTraces,
      recentEtches,
      currentMetaDepth: this.metaDepth,
    });
    const assess = this.promotion && this.metaDepth < this.maxMetaDepth
      ? await this.promotion.prepare(context, this.metaRoot ?? null)
      : undefined;
    const rawProposal = this.metaDepth >= this.maxMetaDepth
      ? {
        knob: 'noveltyPressure' as const,
        delta: 0,
        rationale: 'Max meta-depth reached; preserving current NOVA-EVOLVE genome.',
      }
      : await this.generateProposal(snapshot(context));
    const proposal = this.sanitizeProposal(snapshot(rawProposal));
    const candidate = this.metaDepth >= this.maxMetaDepth
      ? this.getCurrentConfig()
      : this.applyProposal(this.config, proposal);
    const projectedGain = this.metaDepth >= this.maxMetaDepth
      ? 0
      : await this.dryRunProjection(candidate, context);
    const changed = canonicalDigest(this.config) !== canonicalDigest(candidate);
    this.assertBaseline();
    // A synthetic forecast neither grants nor vetoes a consequential promotion.
    // Etch measures continuity of the actual genome, independently of trial efficacy.
    if (assess && changed && !this.deps.etch.scoreConfidence(
      unitGenome(this.config), unitGenome(candidate),
    ).accepted) throw new Error('Evolution candidate below Etch floor');
    const assessment = assess && changed ? await assess(candidate, proposal) : undefined;
    this.assertBaseline();
    const accepted = changed && this.metaDepth < this.maxMetaDepth && (this.guarded
      ? assessment?.verdict === 'supported' && !!assessment.actionReceipt
      : projectedGain >= this.projectedGainThreshold);
    const depth = accepted ? this.metaDepth + 1 : this.metaDepth;

    const decision = this.commitDecision({
      accepted,
      oldConfig: this.getCurrentConfig(),
      newConfig: accepted ? candidate : this.getCurrentConfig(),
      proposal,
      projectedGain,
      ...(assessment ? { assessment } : {}),
      rationale: proposal.rationale,
      depth,
    });

    if (accepted) {
      this.assertBaseline();
      // Only the changed knob is writable on the protected path.
      if (this.guarded && this.deps.proteome &&
          (proposal.knob === 'homeostasis' || proposal.knob === 'mutationTemperature')) {
        this.deps.proteome[proposal.knob] = candidate[proposal.knob];
      }
      this.config = candidate;
      this.metaDepth = depth;
      if (!this.guarded) this.applyKnobsToProteome();
    }
    this.metaRoot = decision.metaMerkleRoot;
    this.decisions.push(decision);
    return snapshot(decision);
  }

  private applyKnobsToProteome(): void {
    const proteome = this.deps.proteome;
    if (!proteome) return;
    proteome.homeostasis = clamp01(this.config.homeostasis);
    proteome.mutationTemperature = clamp01(this.config.mutationTemperature);
  }

  getCurrentConfig(): NovaEvolveConfig {
    return { ...this.config };
  }

  getMetaDepth(): number {
    return this.metaDepth;
  }

  getMetaMerkleRoot(): string | undefined {
    return this.metaRoot;
  }

  getMetaDecisions(limit = this.decisions.length): NovaEvolveMetaDecision[] {
    const safeLimit = Math.max(0, Math.floor(limit));
    if (safeLimit === 0) return [];
    return snapshot(this.decisions.slice(-safeLimit).reverse());
  }

  private async generateProposal(context: NovaEvolveMetaTuneContext): Promise<NovaEvolveMetaProposal | string> {
    // A callback must not receive the tuner (and hence operator dependencies) as its receiver.
    const generate = this.proposalGenerator;
    if (generate) return generate(context);

    const averages = summarizeResults(context.recentResults);
    if (averages.entropy > 0.75 || averages.novelty < 0.35) {
      return {
        knob: 'mutationTemperature',
        delta: this.maxDelta * this.metaMutationTemperature,
        rationale: 'Raise mutation temperature for high-entropy or low-novelty task drift.',
      };
    }
    if (averages.confidence < 0.55 || averages.accuracy < 0.45) {
      return {
        knob: 'noveltyPressure',
        delta: -this.maxDelta * 0.5,
        rationale: 'Reduce novelty pressure while recent confidence/accuracy is weak.',
      };
    }
    return {
      knob: 'noveltyPressure',
      delta: this.maxDelta * 0.5,
      rationale: 'Nudge curiosity upward after stable recent outcomes.',
    };
  }

  private sanitizeProposal(raw: NovaEvolveMetaProposal | string): NovaEvolveMetaProposal {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) as NovaEvolveMetaProposal : raw;
    const knob = parsed.knob;
    if (!NUMERIC_KNOBS.has(knob) && knob !== 'explorationSchedule') {
      throw new Error(`Unsupported NOVA-EVOLVE knob: ${String(knob)}`);
    }
    const rationale = typeof parsed.rationale === 'string' && parsed.rationale.trim().length > 0
      ? parsed.rationale.trim()
      : 'No rationale supplied.';

    if (knob === 'explorationSchedule') {
      if (!SCHEDULES.has(parsed.value as ExplorationSchedule)) {
        throw new Error('explorationSchedule proposals must provide a supported schedule value.');
      }
      return { knob, value: parsed.value as ExplorationSchedule, rationale };
    }

    const requested = Number(parsed.delta ?? 0);
    if (!Number.isFinite(requested)) throw new Error('Proposal delta must be finite');
    const delta = clamp(requested, -this.maxDelta, this.maxDelta);
    return { knob, delta, rationale };
  }

  private applyProposal(config: NovaEvolveConfig, proposal: NovaEvolveMetaProposal): NovaEvolveConfig {
    const next = { ...config };
    if (proposal.knob === 'explorationSchedule') {
      next.explorationSchedule = proposal.value as ExplorationSchedule;
      return normalizeConfig(next);
    }
    const knob = proposal.knob as NumericNovaEvolveKnob;
    next[knob] = Number(next[knob]) + Number(proposal.delta ?? 0);
    return normalizeConfig(next);
  }

  private async dryRunProjection(candidate: NovaEvolveConfig, context: NovaEvolveMetaTuneContext): Promise<number> {
    const baseline = scoreConfig(this.config, context);
    const candidateScore = scoreConfig(candidate, context);
    const localProjection = () => {
      let horizonWeightedGain = 0;
      for (let step = 0; step < this.dryRunHorizon; step += 1) {
        horizonWeightedGain += (candidateScore - baseline) * (1 - step * 0.08);
      }
      return Math.max(0, horizonWeightedGain / this.dryRunHorizon);
    };

    if (this.accelerator.mode === 'cpu') return localProjection();

    const accelerated = await this.accelerator.accelerate<{ projectedGain?: number }>('meta-dry-run', {
      currentConfig: this.getCurrentConfig(),
      candidate: snapshot(candidate),
      context: snapshot(context),
      baseline,
      candidateScore,
      dryRunHorizon: this.dryRunHorizon,
    });
    return typeof accelerated.projectedGain === 'number' && Number.isFinite(accelerated.projectedGain)
      ? Math.max(0, accelerated.projectedGain)
      : localProjection();
  }

  private commitDecision(input: Omit<NovaEvolveMetaDecision, 'metaMerkleRoot' | 'timestamp' | 'traceHash' | 'etchHash' | 'device' | 'accelerator'>): NovaEvolveMetaDecision {
    const timestamp = this.now().toISOString();
    const metaMerkleRoot = canonicalDigest({
      parentHash: this.metaRoot ?? null,
      type: 'NOVA_EVOLVE_META_TUNE',
      timestamp,
      input,
    });
    const contextVector = genomeVector(input.oldConfig);
    const synthesisVector = genomeVector(input.newConfig);
    const decisionConfidence = clamp01(input.projectedGain / Math.max(this.projectedGainThreshold, 0.001));
    const diagnostic = [decisionConfidence, decisionConfidence, decisionConfidence];
    const etch = this.guarded
      ? input.accepted
        ? this.deps.etch.applyEtch(unitGenome(input.oldConfig), unitGenome(input.newConfig), 'nova-evolve-reviewed')
        : undefined
      : this.deps.etch.applyEtch(diagnostic, [...diagnostic],
        input.accepted ? 'nova-evolve-meta-tune-accepted' : 'nova-evolve-meta-tune-rejected');
    if (this.guarded && input.accepted && !etch?.hash) throw new Error('Evolution Etch not committed');
    const trace = this.deps.stigmergy.recordTrace(contextVector, synthesisVector, {
      type: 'NOVA_EVOLVE_META_TUNE',
      accepted: input.accepted,
      projectedGain: input.projectedGain,
      metaMerkleRoot,
      ...(this.guarded
        ? { proposalDigest: canonicalDigest(input.proposal), origin: 'synthetic', resultRoot: input.assessment?.resultRoot }
        : { proposal: snapshot(input.proposal) }),
      depth: input.depth,
      device: this.accelerator.device,
      acceleratorMode: this.accelerator.mode,
    });
    const acceleratorSeal = attachAcceleratorProvenance(
      { metaMerkleRoot, projectedGain: input.projectedGain, traceHash: trace.hash, etchHash: etch?.hash },
      {
        op: 'meta-dry-run',
        mode: this.accelerator.mode,
        device: this.accelerator.device,
        provider: 'NovaEvolveTuner',
        fallback: this.accelerator.mode === 'cpu',
        fallbackReason: this.accelerator.mode === 'cpu' ? 'local projection path' : undefined,
      },
    );
    return {
      ...input,
      metaMerkleRoot,
      timestamp,
      device: this.accelerator.device,
      accelerator: acceleratorSeal._provenance,
      traceHash: trace.hash,
      etchHash: etch?.hash,
    };
  }
}

function normalizeConfig(config: NovaEvolveConfig): NovaEvolveConfig {
  return {
    mutationTemperature: clamp(config.mutationTemperature, 0.1, 0.98),
    noveltyPressure: clamp(config.noveltyPressure, 0.1, 0.98),
    maxVariants: Math.round(clamp(config.maxVariants, 1, 15)),
    recallTopK: Math.round(clamp(config.recallTopK, 1, 16)),
    entropyThreshold: clamp(config.entropyThreshold, 0.1, 0.98),
    confidenceDecay: clamp(config.confidenceDecay, 0.5, 0.99),
    explorationSchedule: SCHEDULES.has(config.explorationSchedule)
      ? config.explorationSchedule
      : DEFAULT_NOVA_EVOLVE_CONFIG.explorationSchedule,
    homeostasis: clamp(config.homeostasis ?? DEFAULT_NOVA_EVOLVE_CONFIG.homeostasis, 0, 1),
  };
}

function summarizeResults(results: NovaEvolveTaskResult[]) {
  if (results.length === 0) {
    return { accuracy: 0.5, novelty: 0.5, latency: 10, entropy: 0.5, confidence: 0.7 };
  }
  return {
    accuracy: average(results.map((r) => r.accuracy ?? 0.5)),
    novelty: average(results.map((r) => r.noveltyScore ?? r.novelty ?? 0.5)),
    latency: average(results.map((r) => r.latencyMs ?? 10)),
    entropy: average(results.map((r) => r.entropy ?? 0.5)),
    confidence: average(results.map((r) => r.confidence ?? 0.7)),
  };
}

function scoreConfig(config: NovaEvolveConfig, context: NovaEvolveMetaTuneContext): number {
  const averages = summarizeResults(context.recentResults);
  const historicalCorrelation = inferNoveltyAccuracyCorrelation(context.recentTraces, context.recentEtches);
  const explorationFit = 1 - Math.abs(config.mutationTemperature - targetMutation(averages.entropy));
  const noveltyFit = 1 - Math.abs(config.noveltyPressure - targetNoveltyPressure(averages));
  const breadthFit = 1 - Math.abs(config.maxVariants - targetVariantCount(averages.latency)) / 15;
  const recallFit = 1 - Math.abs(config.recallTopK - 6) / 16;
  const entropyFit = 1 - Math.abs(config.entropyThreshold - 0.68);
  const decayFit = 1 - Math.abs(config.confidenceDecay - 0.92);
  const scheduleFit = config.explorationSchedule === (averages.entropy > 0.7 ? 'adaptive' : 'linear') ? 1 : 0.85;
  // v2.4 edge-of-chaos pairing: the homeostasis knob targets a
  // moderate pull-back when entropy is high (chaotic regime needs
  // gentle restoration) and a stronger pull-back when entropy is
  // low (over-ordered regime needs less chaos suppression). The
  // target is independent of `mutationTemperature` so changes to
  // either knob don't compound through this term — they show up
  // independently in `explorationFit` vs `homeostasisFit`.
  const homeostasisTarget = averages.entropy > 0.7 ? 0.4 : 0.6;
  const homeostasisFit = 1 - Math.abs(config.homeostasis - homeostasisTarget);

  return clamp01((
    0.20 * clamp01(explorationFit) +
    0.22 * clamp01(noveltyFit) +
    0.14 * clamp01(breadthFit) +
    0.10 * clamp01(recallFit) +
    0.10 * clamp01(entropyFit) +
    0.08 * clamp01(decayFit) +
    0.06 * scheduleFit +
    0.10 * clamp01(homeostasisFit)
  ) * historicalCorrelation);
}

function inferNoveltyAccuracyCorrelation(traces: PheromoneTrace[], etches: EtchRecord[]): number {
  const traceMean = traces.length === 0 ? 0.71 : average(traces.map((trace) => Math.max(0, trace.weight)));
  const etchMean = etches.length === 0 ? 0.71 : average(etches.map((etch) => Math.max(0, etch.deltaWeight)));
  return clamp(traceMean * 0.55 + etchMean * 0.45, 0.35, 0.95);
}

function unitGenome(config: NovaEvolveConfig): ContextTensor {
  const vector = genomeVector(config);
  normalizeInPlace(vector);
  return vector;
}

function genomeVector(config: NovaEvolveConfig): ContextTensor {
  return [
    config.mutationTemperature,
    config.noveltyPressure,
    config.maxVariants / 15,
    config.recallTopK / 16,
    config.entropyThreshold,
    config.confidenceDecay,
    config.explorationSchedule === 'linear' ? 0.33 : config.explorationSchedule === 'exponential' ? 0.66 : 1,
    config.homeostasis,
  ];
}

function targetMutation(entropy: number): number {
  if (entropy > 0.75) return 0.9;
  if (entropy < 0.4) return 0.78;
  return 0.85;
}

function targetNoveltyPressure(results: ReturnType<typeof summarizeResults>): number {
  if (results.entropy > 0.75) return 0.55;
  if (results.confidence < 0.55 || results.accuracy < 0.45) return 0.35;
  return 0.45;
}

function targetVariantCount(latencyMs: number): number {
  if (latencyMs > 12) return 4;
  if (latencyMs < 6) return 7;
  return 5;
}

function average(values: number[]): number {
  let sum = 0;
  let count = 0;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    sum += value;
    count += 1;
  }
  return count === 0 ? 0 : sum / count;
}

function clamp01(x: number): number {
  return clamp(x, 0, 1);
}

function clamp(x: number, min: number, max: number): number {
  if (!Number.isFinite(x)) return min;
  if (x < min) return min;
  if (x > max) return max;
  return x;
}

async function safeReadText(response: Response): Promise<string | null> {
  try {
    const text = await response.text();
    return text.length > 0 ? text.slice(0, 512) : null;
  } catch {
    return null;
  }
}
