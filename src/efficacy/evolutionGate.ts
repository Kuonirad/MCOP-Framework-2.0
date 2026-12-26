// SPDX-License-Identifier: Apache-2.0
import { MCOP_DEFAULT_ORCHESTRATOR } from '../config/mcop.config';
import { authorizeAction, retainAndVerify, type ActionGuard } from '../core/actionGuard';
import { canonicalDigest } from '../core/canonicalEncoding';
import type { NovaEvolveConfig, NovaEvolveMetaProposal, NovaEvolveMetaTuneContext } from '../core/novaEvolveTuner';
import { ReasoningSession, type ReasoningReceipt } from '../core/reasoningReceipts';
import { snapshot } from '../core/snapshot';
import { runEfficacyProgram, type EfficacyInputs } from './efficacyProgram';
import { detectLeakage } from './isolationBarrier';
import { validateProtocol, verifyPreRegistration } from './preRegistration';
import type { EfficacyOutput, EfficacyReport, EfficacyTask, EfficacyVerdict, Rater } from './types';

export interface EvolutionStudy extends Omit<EfficacyInputs, 'systems' | 'raters'> {
  /** Operator-authenticated judges. Model-generated scores are ineligible. */
  raters: ReadonlyArray<Rater & { origin: 'independent' }>;
  /** Execute an isolated copy of the specified genome. Never use the live Proteome. */
  run(config: NovaEvolveConfig, task: EfficacyTask): Promise<EfficacyOutput> | EfficacyOutput;
}

export interface EvolutionAction {
  target: string;
  kind: 'mcop-evolution/v1';
  baseline: NovaEvolveConfig;
  candidate: NovaEvolveConfig;
  parentHash: string | null;
  depth: number;
  contextDigest: string;
  proposalDigest: string;
  studyRoot: string;
  resultRoot: string;
  reportMerkleRoot: string;
}

export interface EvolutionPolicy {
  /** Stable operator-owned identifier including deployment and model revision. */
  target: string;
  nextStudy(): Promise<EvolutionStudy> | EvolutionStudy;
  actions: ActionGuard<EvolutionAction>;
  /** Store private report material inside the evaluation boundary. */
  archive(report: EfficacyReport): Promise<boolean>;
  now?: () => Date;
}

export interface EvolutionAssessment {
  verdict: EfficacyVerdict;
  studyRoot: string;
  resultRoot: string;
  reportMerkleRoot: string;
  /** Included only after separate authorization. The receipt itself records the reviewed intent. */
  actionReceipt?: ReasoningReceipt;
}

async function anchor(
  actions: EvolutionPolicy['actions'], actionId: string, claim: Record<string, unknown>,
): Promise<string> {
  const session = new ReasoningSession();
  const receipt = session.receiptFor(session.addClaim({ ...claim, actionId }));
  await retainAndVerify(actions, actionId, receipt);
  return receipt.root;
}

/** Only the host owns this gate. A proposal generator sees only its detached tuning context. */
export class EvolutionGate {
  readonly #policy: EvolutionPolicy;

  constructor(policy: EvolutionPolicy) {
    this.#policy = policy;
  }

  async prepare(input: NovaEvolveMetaTuneContext, parentHash: string | null) {
    const context = snapshot(input);
    const { actions, now = () => new Date() } = this.#policy;
    const target = this.#policy.target.trim();
    if (!target) throw new Error('Missing evolution deployment target');
    const startedAt = now().getTime();
    const study = await this.#policy.nextStudy();
    const { vault, capability } = study;
    const run = study.run.bind(study);
    const sealed = snapshot(study.sealed);
    const { protocol, preRegistrationHash } = sealed;
    const tasks = vault.reveal(capability);
    const salt = vault.revealSalt(capability);
    const raters = study.raters.map(r => ({ id: r.id.trim().toLowerCase(), origin: r.origin, rate: r.rate.bind(r) }));
    const identities = raters.map(r => r.id);
    const contextDigest = canonicalDigest(context);
    const rule = protocol.decisionRule;
    const minimum = MCOP_DEFAULT_ORCHESTRATOR.novaEvolveTuner.validationSplitSize;

    if (!verifyPreRegistration(sealed) || validateProtocol(protocol).length ||
        !(Date.parse(sealed.sealedAt) < startedAt) || protocol.heldOutCommitment !== vault.commitment ||
        !salt.trim() || tasks.length < minimum || protocol.reliability.floor < 0.667 ||
        rule.sampling !== 'paired-tasks' || rule.direction !== 'treatment-greater' || rule.minCliffsDelta <= 0 ||
        rule.ciLevel < 0.95 || rule.ciLevel > 0.999 || rule.bootstrapResamples < 500 ||
        raters.length < 2 || raters.some(r => !r.id || r.origin !== 'independent') ||
        new Set(identities).size !== identities.length) {
      throw new Error('Invalid independent evolution study');
    }

    const checkIsolation = async (observed: unknown) => {
      if (detectLeakage(observed, vault, capability).violations.length) {
        await actions.escalate(contextDigest, 'requires_human_review');
        throw new Error('Held-out leakage in evolution trial');
      }
    };
    await checkIsolation(context);

    let used = false;
    return async (next: NovaEvolveConfig, proposed: NovaEvolveMetaProposal): Promise<EvolutionAssessment> => {
      if (used) throw new Error('Evolution trial already consumed');
      used = true;
      const baseline = context.currentConfig;
      const candidate = snapshot(next);
      const proposal = snapshot(proposed);
      await checkIsolation(proposal);
      const depth = context.currentMetaDepth + 1;
      const proposalDigest = canonicalDigest(proposal);
      const baselineDigest = canonicalDigest(baseline);
      const candidateDigest = canonicalDigest(candidate);
      if (baselineDigest === candidateDigest) throw new Error('Unchanged evolution candidate');

      // The create-only key is per cohort, independent of candidate and protocol.
      // Failed and inconclusive trials also spend the cohort.
      const studyRoot = await anchor(actions, 'nova-study-' + vault.commitment, {
        kind: 'mcop-evolution-study/v1', target, preRegistrationHash, parentHash, depth,
        contextDigest, proposalDigest, baselineDigest, candidateDigest,
        taskCommitment: canonicalDigest({ salt, tasks }),
        panelCommitment: canonicalDigest({ salt, identities }),
      });
      const report = await runEfficacyProgram({
        sealed, vault, capability, raters,
        systems: [
          { id: 'baseline', arm: 'control', run: task => run(snapshot(baseline), task) },
          { id: 'candidate', arm: 'treatment', run: task => run(snapshot(candidate), task) },
        ],
      }, { now, observedTunerContext: { context, proposal } });

      const { reportMerkleRoot, verdict } = report;
      const resultRoot = await anchor(actions, 'nova-result-' + studyRoot, {
        kind: 'mcop-evolution-result/v1', studyRoot, reportMerkleRoot, verdict,
      });
      if (await this.#policy.archive(snapshot(report)) !== true) throw new Error('Report archive failed');
      const assessment = { verdict, studyRoot, resultRoot, reportMerkleRoot };
      if (verdict !== 'supported') {
        if (verdict !== 'not-supported') await actions.escalate(resultRoot, 'requires_human_review');
        return assessment;
      }

      const action: EvolutionAction = {
        kind: 'mcop-evolution/v1', target, baseline, candidate, parentHash, depth,
        contextDigest, proposalDigest, studyRoot, resultRoot, reportMerkleRoot,
      };
      const actionReceipt = await authorizeAction(actions, action, {
        kind: action.kind, studyRoot, resultRoot, baselineDigest, candidateDigest,
      });
      return { ...assessment, actionReceipt };
    };
  }
}
