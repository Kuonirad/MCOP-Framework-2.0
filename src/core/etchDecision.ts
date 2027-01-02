// SPDX-License-Identifier: Apache-2.0
import type { EtchRecord } from './types';

/** Validate the decision independently of the event seal or storage format. */
export function validEtchDecision(hash: unknown, details: EtchRecord | Record<string, unknown>): boolean {
  const { deltaWeight, status, reason, confidenceScore, confidenceFloor } = details;
  if (typeof deltaWeight !== 'number' || !Number.isFinite(deltaWeight)) return false;
  if (hash === '') {
    return status === 'SKIPPED_ETCh' && reason === 'skipped-low-confidence' &&
      details.note === reason && typeof confidenceFloor === 'number' &&
      Number.isFinite(confidenceFloor) && deltaWeight < confidenceFloor &&
      typeof confidenceScore === 'number' && confidenceScore >= 0 && confidenceScore <= 1;
  }
  // Backends can supply their own nonempty identifiers for committed records.
  return typeof hash === 'string' && hash.length > 0 &&
    status === undefined && reason === undefined &&
    confidenceScore === undefined && confidenceFloor === undefined;
}
