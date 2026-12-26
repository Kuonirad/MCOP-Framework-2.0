import { authorizeAction, type ActionGuard } from '../core/actionGuard';
import { isHexSha256, type ReasoningReceipt } from '../core/reasoningReceipts';
import type { PreparedDispatch } from './baseAdapter';
import type { AdapterRequest } from './types';

export { consequentialMode } from '../core/actionGuard';
export { snapshot } from '../core/snapshot';

export type ActionPolicy = ActionGuard<{
  platform: string; request: AdapterRequest; dispatch: PreparedDispatch;
}>;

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
  return authorizeAction(policy, action, {
    kind: 'mcop-action/v1', platform, etchHash, traceHash: trace.hash,
  });
}
