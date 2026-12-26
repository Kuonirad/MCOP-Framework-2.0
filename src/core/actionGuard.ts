import { canonicalDigest } from './canonicalEncoding';
import {
  ReasoningSession, receiptMatchesAnchor, verifyReceipt,
  type ReasoningReceipt,
} from './reasoningReceipts';
import { independentGrounding, isIndependent, type RetrievalResult } from '../utils/evidenceRetriever';
import { GuardianMetaReasoner, type GuardianStatus } from '../utils/guardianMetaReasoner';
import { snapshot } from './snapshot';

/** Operator-owned dependencies. Never construct this object from request data. */
export interface ActionGuard<T> {
  review(actionDigest: string, action: T): Promise<{
    actionId: string;
    evidence: RetrievalResult[];
    upstreamStatus: GuardianStatus;
  }>;
  escalate(actionDigest: string, status: GuardianStatus): Promise<void>;
  /** Must create a new immutable record. A duplicate ID must fail. */
  retain(actionId: string, receipt: ReasoningReceipt): Promise<boolean>;
  readRoot(actionId: string): Promise<string>;
  /** Consume a separate authorization bound to this action and its receipt. */
  authorize(actionId: string, actionDigest: string, root: string): Promise<boolean>;
  minGrounding?: number;
}

export function consequentialMode(): boolean {
  const flag = typeof process !== 'undefined' ? process.env.MCOP_CONSEQUENTIAL : undefined;
  if (flag === undefined || flag === '0' || flag === 'false') return false;
  if (flag === '1' || flag === 'true') return true;
  throw new Error('Invalid MCOP_CONSEQUENTIAL setting');
}

export async function retainAndVerify(
  policy: Pick<ActionGuard<unknown>, 'retain' | 'readRoot'>,
  actionId: string,
  receipt: ReasoningReceipt,
): Promise<void> {
  if (await policy.retain(actionId, snapshot(receipt)) !== true) {
    throw new Error('Custodian rejected action receipt');
  }
  const anchor = await policy.readRoot(actionId);
  if (!verifyReceipt(receipt).valid || !receiptMatchesAnchor(receipt, anchor)) {
    throw new Error('Independent action root unavailable or mismatched');
  }
}

type ActionBinding =
  | { kind: 'mcop-action/v1'; platform: string; etchHash: string; traceHash: string }
  | { kind: 'mcop-evolution/v1'; studyRoot: string; resultRoot: string;
      baselineDigest: string; candidateDigest: string };

/** The caller must verify action-specific prerequisites before entering this shared gate. */
export async function authorizeAction<T>(
  policy: ActionGuard<T>, action: T, binding: ActionBinding,
): Promise<ReasoningReceipt> {
  const actionDigest = canonicalDigest(action);
  const review = snapshot(await policy.review(actionDigest, snapshot(action)));
  const { actionId, evidence, upstreamStatus } = review;
  const guardian = new GuardianMetaReasoner({
    minGrounding: policy.minGrounding ?? 0.7, strictMode: true, requireEvidenceForRatification: true,
  });
  const { grounding, evidenceCount } = independentGrounding(evidence);
  const verdict = guardian.check({ id: actionDigest, kind: 'solution', groundingIndex: grounding, evidenceCount });
  if (!verdict.passed || verdict.requiresHumanReview || upstreamStatus !== 'ratified') {
    const status = verdict.requiresHumanReview || !['ratified', 'contested'].includes(upstreamStatus)
      ? 'requires_human_review' : 'contested';
    await policy.escalate(actionDigest, status);
    throw new Error('Guardian escalation required before authorization');
  }
  if (!actionId?.trim()) throw new Error('Missing action ID');
  const session = new ReasoningSession();
  const index = session.addClaim({
    ...binding, actionId, actionDigest,
    evidenceDigest: canonicalDigest(evidence.filter(r => isIndependent(r.evidence))),
    auditDigest: canonicalDigest(evidence.filter(r => !isIndependent(r.evidence))),
    grounding, evidenceCount, threshold: verdict.threshold,
    guardian: verdict.status, upstreamStatus,
  });
  const receipt = session.receiptFor(index);
  await retainAndVerify(policy, actionId, receipt);
  if (await policy.authorize(actionId, actionDigest, receipt.root) !== true) {
    throw new Error('Action authorization denied');
  }
  if (canonicalDigest(action) !== actionDigest) {
    throw new Error('Action changed during review');
  }
  return receipt;
}
