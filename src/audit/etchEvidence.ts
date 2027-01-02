// SPDX-License-Identifier: Apache-2.0
import type { EtchRecord } from '../core/types';

export interface EtchEvidence {
  /** Canonical digest for a commit, or null for a rejected Etch. */
  etchHash: string | null;
  skippedEtch?: Required<Pick<EtchRecord,
    'status' | 'reason' | 'deltaWeight' | 'confidenceScore' | 'confidenceFloor'
  >>;
}

/** Only deterministic decision fields belong in report and growth hashes. */
export function etchEvidence(record: EtchRecord): EtchEvidence {
  if (record.hash) return { etchHash: record.hash };
  const { status, reason, deltaWeight, confidenceScore, confidenceFloor } = record;
  if (!status || !reason || confidenceScore === undefined || confidenceFloor === undefined) {
    throw new Error('Missing rejected Etch evidence');
  }
  return {
    etchHash: null,
    skippedEtch: { status, reason, deltaWeight, confidenceScore, confidenceFloor },
  };
}
