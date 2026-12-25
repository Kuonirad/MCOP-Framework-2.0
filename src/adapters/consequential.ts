import { canonicalDigest } from '../core/canonicalEncoding';
import {
  isHexSha256, ReasoningSession, receiptMatchesAnchor, verifyReceipt,
  type ReasoningReceipt,
} from '../core/reasoningReceipts';
import { independentGrounding, isIndependent, type RetrievalResult } from '../utils/evidenceRetriever';
import { GuardianMetaReasoner, type GuardianStatus } from '../utils/guardianMetaReasoner';
import type { PreparedDispatch } from './baseAdapter';
import type { AdapterRequest } from './types';

/** Operator-owned dependencies. Never construct this object from request data. */
export interface ActionPolicy {
  review(actionDigest: string, action: {
    platform: string; request: AdapterRequest; dispatch: PreparedDispatch;
  }): Promise<{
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

/** Keep caller-owned data detached while awaiting review and authorization. */
export function snapshot<T>(value: T): T {
  const json = JSON.stringify(value, (_, v) => {
    if (typeof v === 'function' || typeof v === 'symbol' ||
        (typeof v === 'number' && !Number.isFinite(v))) {
      throw new TypeError('Consequential dispatch requires JSON data');
    }
    return v;
  });
  return JSON.parse(json) as T;
}

export async function authorizeDispatch(
  policy: ActionPolicy,
  platform: string,
  request: AdapterRequest,
  dispatch: PreparedDispatch,
): Promise<ReasoningReceipt> {
  const { etchHash, trace } = dispatch;
  if (!isHexSha256(etchHash) || !isHexSha256(trace.hash)) {
    throw new Error('Missing committed Etch or trace');
  }
  const action = { platform, request, dispatch };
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
    kind: 'mcop-action/v1', actionId, actionDigest, platform, etchHash, traceHash: trace.hash,
    evidenceDigest: canonicalDigest(evidence.filter(r => isIndependent(r.evidence))),
    auditDigest: canonicalDigest(evidence.filter(r => !isIndependent(r.evidence))),
    grounding, evidenceCount, threshold: verdict.threshold,
    guardian: verdict.status, upstreamStatus,
  });
  const receipt = session.receiptFor(index);
  if (await policy.retain(actionId, snapshot(receipt)) !== true) {
    throw new Error('Custodian rejected action receipt');
  }
  const anchor = await policy.readRoot(actionId);
  if (!verifyReceipt(receipt).valid || !receiptMatchesAnchor(receipt, anchor)) {
    throw new Error('Independent action root unavailable or mismatched');
  }
  if (await policy.authorize(actionId, actionDigest, receipt.root) !== true) {
    throw new Error('Action authorization denied');
  }
  if (canonicalDigest(action) !== actionDigest) {
    throw new Error('Action changed during review');
  }
  return receipt;
}
