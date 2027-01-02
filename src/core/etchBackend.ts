/**
 * EtchStorageBackend — pluggable persistence for HolographicEtch.
 *
 * Allows durable storage of EtchRecords (and optionally the growth ledger)
 * so that organelle merges and normal confidence etches survive restarts.
 */

import type { EtchRecord } from './types';
import { validEtchDecision } from './etchDecision';
import type { PositiveGrowthEvent } from './positiveResonanceAmplifier';
import type { EtchSnapshot, SnapshotMetadata } from './snapshotTypes';

export interface EtchStorageBackend {
  appendEtch(record: EtchRecord): Promise<void> | void;
  appendAudit?(record: EtchRecord): Promise<void> | void;

  loadRecentEtches(limit: number): Promise<EtchRecord[]> | EtchRecord[];
  loadAudit?(limit: number): Promise<EtchRecord[]> | EtchRecord[];

  appendGrowthEvent?(event: PositiveGrowthEvent): Promise<void> | void;
  loadGrowthEvents?(limit: number): Promise<PositiveGrowthEvent[]> | PositiveGrowthEvent[];

  /**
   * Create a versioned snapshot of the etch state (including growth ledger if present).
   */
  createSnapshot?(options?: { note?: string; source?: 'organelle' | 'normal' | 'mixed' }): Promise<EtchSnapshot> | EtchSnapshot;

  /**
   * Restore from a versioned EtchSnapshot.
   * Implementations should perform integrity checks (hash chain / root verification).
   */
  restoreFromSnapshot?(snapshot: EtchSnapshot): Promise<void> | void;

  clear?(): Promise<void> | void;
}

export class InMemoryEtchBackend implements EtchStorageBackend {
  private etches: EtchRecord[] = [];
  private audit: EtchRecord[] = [];
  private growth: PositiveGrowthEvent[] = [];

  appendEtch(record: EtchRecord): void {
    this.etches.push(record);
  }

  appendAudit(record: EtchRecord): void {
    this.audit.push(record);
  }

  loadRecentEtches(limit: number): EtchRecord[] {
    return this.etches.slice(-limit).reverse();
  }

  loadAudit(limit: number): EtchRecord[] {
    return this.audit.slice(-limit).reverse();
  }

  appendGrowthEvent(event: PositiveGrowthEvent): void {
    this.growth.push(event);
  }

  loadGrowthEvents(limit: number): PositiveGrowthEvent[] {
    return this.growth.slice(-limit).reverse();
  }

  clear(): void {
    this.etches = [];
    this.audit = [];
    this.growth = [];
  }
}

/**
 * Simple file-based durable backend using JSONL.
 */
export class FileEtchBackend implements EtchStorageBackend {
  private readonly etchPath: string;
  private readonly auditPath?: string;
  private readonly growthPath?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly fs: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly path: any;

  constructor(basePath: string, options: { audit?: boolean; growthLedger?: boolean } = {}) {
    // Dynamic require keeps these Node-only modules out of the browser/Edge bundle.
    const dynamicRequire: NodeRequire = eval('require');
    this.fs = dynamicRequire('fs');
    this.path = dynamicRequire('path');

    this.etchPath = basePath.endsWith('.jsonl') ? basePath : basePath + '.etches.jsonl';
    if (options.audit) {
      this.auditPath = basePath.replace(/\.jsonl$/, '') + '.audit.jsonl';
    }
    if (options.growthLedger) {
      this.growthPath = basePath.replace(/\.jsonl$/, '') + '.growth.jsonl';
    }

    const dir = this.path.dirname(this.etchPath);
    // mkdirSync with recursive: true is idempotent and does not throw if dir exists
    this.fs.mkdirSync(dir, { recursive: true });
  }

  appendEtch(record: EtchRecord): void {
    this.fs.appendFileSync(this.etchPath, JSON.stringify(record) + '\n', 'utf8');
  }

  appendAudit(record: EtchRecord): void {
    if (this.auditPath) {
      this.fs.appendFileSync(this.auditPath, JSON.stringify(record) + '\n', 'utf8');
    }
  }

  private safeReadFile(filePath: string): string | null {
    try {
      return this.fs.readFileSync(filePath, 'utf8');
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') return null;
      throw err;
    }
  }

  loadRecentEtches(limit: number): EtchRecord[] {
    const raw = this.safeReadFile(this.etchPath);
    if (raw === null) return [];
    const lines = raw.trim().split('\n').filter(Boolean);
    const all = lines.map((l: string) => JSON.parse(l));
    return all.slice(-limit).reverse();
  }

  loadAudit(limit: number): EtchRecord[] {
    if (!this.auditPath) return [];
    const raw = this.safeReadFile(this.auditPath);
    if (raw === null) return [];
    const lines = raw.trim().split('\n').filter(Boolean);
    const all = lines.map((l: string) => JSON.parse(l));
    return all.slice(-limit).reverse();
  }

  appendGrowthEvent(event: PositiveGrowthEvent): void {
    if (this.growthPath) {
      this.fs.appendFileSync(this.growthPath, JSON.stringify(event) + '\n', 'utf8');
    }
  }

  loadGrowthEvents(limit: number): PositiveGrowthEvent[] {
    if (!this.growthPath) return [];
    const raw = this.safeReadFile(this.growthPath);
    if (raw === null) return [];
    const lines = raw.trim().split('\n').filter(Boolean);
    return lines.map((l: string) => JSON.parse(l)).slice(-limit).reverse();
  }

  createSnapshot(options: { note?: string; source?: 'organelle' | 'normal' | 'mixed' } = {}): EtchSnapshot {
    const etches = this.loadRecentEtches(Number.MAX_SAFE_INTEGER);
    const audit = this.auditPath ? this.loadAudit(Number.MAX_SAFE_INTEGER) : undefined;
    const growth = this.growthPath ? this.loadGrowthEvents(Number.MAX_SAFE_INTEGER) : undefined;

    const metadata: SnapshotMetadata = {
      version: 1,
      createdAt: new Date().toISOString(),
      source: options.source ?? 'mixed',
      note: options.note,
    };

    return {
      metadata,
      etches,
      audit,
      growthEvents: growth,
    };
  }

  restoreFromSnapshot(snapshot: EtchSnapshot): void {
    if (snapshot.metadata.version !== 1) {
      throw new Error(`Unsupported etch snapshot version: ${snapshot.metadata.version}`);
    }

    if (snapshot.audit?.length && !this.auditPath) {
      throw new Error('Enable audit storage before restoring an Etch audit trail');
    }
    if (snapshot.growthEvents?.length && !this.growthPath) {
      throw new Error('Enable growth storage before restoring growth events');
    }

    // Validate both streams before replacing any existing data. Snapshots
    // lack the original vectors, so these checks cannot recompute digests.
    for (const record of snapshot.etches) {
      if (!record.hash || record.hash.length < 10 || !validEtchDecision(record.hash, record)) {
        throw new Error(`Invalid etch hash or decision during restore: ${record.hash}`);
      }
    }
    for (const record of snapshot.audit ?? []) {
      if (!validEtchDecision(record.hash, record)) throw new Error('Invalid Etch audit decision');
    }

    this.clear();

    // Snapshots are newest first. Append oldest first to preserve replay order.
    for (const r of [...snapshot.etches].reverse()) this.appendEtch(r);
    for (const r of [...(snapshot.audit ?? [])].reverse()) this.appendAudit(r);
    for (const e of [...(snapshot.growthEvents ?? [])].reverse()) this.appendGrowthEvent(e);
  }

  clear(): void {
    [this.etchPath, this.auditPath, this.growthPath].forEach(p => {
      if (!p) return;
      try {
        this.fs.writeFileSync(p, '', 'utf8');
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') throw err;
      }
    });
  }
}
