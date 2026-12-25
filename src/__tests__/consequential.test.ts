/** @jest-environment node */
import { HolographicEtch } from '../core/holographicEtch';
import { HolographicEtch as CoreEtch } from '../../packages/core/src/holographicEtch';
import { NovaNeoEncoder } from '../core/novaNeoEncoder';
import { StigmergyV5 } from '../core/stigmergyV5';
import { verifyReceipt, type ReasoningReceipt } from '../core/reasoningReceipts';
import { GenericProductionAdapter } from '../adapters/genericProductionAdapter';
import { ReceiptCustodian } from '../adapters/receiptCustodian';
import type { ActionPolicy } from '../adapters/consequential';
import { InMemoryEvidenceRetriever, independentGrounding, type RetrievalResult } from '../utils/evidenceRetriever';

describe.each([HolographicEtch, CoreEtch])('Etch calibration', Etch => {
  it.each([2, 8, 64, 768, 1536])('calibrates the floor at dimension %i', dimensions => {
    const etch = new Etch();
    const vector = new NovaNeoEncoder({ dimensions, normalize: true }).encode('a lunar traverse');
    expect(etch.scoreConfidence(vector, vector).accepted).toBe(true);
    expect(etch.applyEtch(vector, vector).deltaWeight).toBeCloseTo(1 / dimensions, 12);
    const a = [1, ...Array(dimensions - 1).fill(0)];
    for (const x of [-1, 0, 0.649, 0.65, 0.651]) {
      const b = [x, Math.sqrt(1 - x*x), ...Array(dimensions - 2).fill(0)];
      expect(etch.scoreConfidence(a, b).accepted).toBe(x >= 0.65);
      expect(!!etch.applyEtch(a, b).hash).toBe(x >= 0.65);
    }
  });

  it('preserves raw scaling and rejects degenerate pairs', () => {
    expect(new Etch().applyEtch([0.6, 0.6], [0.6, 0.6]).hash).toBe('');
    expect(new Etch().applyEtch([2, 2], [1, 1]).deltaWeight).toBe(2);
    const etch = new Etch({ confidenceFloor: 0 });
    for (const [a, b] of [[[], []], [[1], [0]], [[1], [1, 0]], [[1], [NaN]]]) {
      expect(etch.scoreConfidence(a, b).accepted).toBe(false);
      expect(etch.applyEtch(a, b).hash).toBe('');
    }
  });
});

const observed: RetrievalResult = {
  evidence: { content: 'build passed', origin: 'independent', source: 'log', weight: 0.85 },
  retrieverName: 'audit', similarity: 1,
};
const generated: RetrievalResult = {
  evidence: { content: 'build', origin: 'synthetic', source: 'model', weight: 1 },
  retrieverName: 'model', similarity: 1,
};

it('filters before ranking and aggregation', () => {
  const retriever = new InMemoryEvidenceRetriever([generated.evidence, observed.evidence]);
  expect(retriever.retrieve('build', 1)[0].evidence.source).toBe('log');
  const mixed = [generated, observed, observed,
    { ...observed, evidence: { ...observed.evidence, source: 'internal_analysis' } },
    { ...observed, evidence: { ...observed.evidence, source: 'x', metadata: { synthetic: true } } }];
  expect(independentGrounding(mixed)).toEqual({ grounding: 0.85, evidenceCount: 1 });
});

const request = () => ({ prompt: 'stage', payload: { target: 'staging' }, metadata: { approved: true, consequential: false } });
function fixture(overrides: Partial<ActionPolicy> = {}) {
  const calls: string[] = [];
  const store = new Map<string, ReasoningReceipt>();
  const policy: ActionPolicy = {
    async review() {
      calls.push('review');
      return { actionId: 'op1', evidence: [observed, generated], upstreamStatus: 'ratified' };
    },
    async escalate() { calls.push('escalate'); },
    async retain(id, receipt) {
      calls.push('retain');
      if (store.has(id)) return false;
      store.set(id, receipt);
      return true;
    },
    async readRoot(id) { calls.push('read'); return store.get(id)!.root; },
    async authorize(id, digest, root) {
      calls.push('authorize');
      const record = store.get(id)!;
      return record.root === root && (record.claim as { actionDigest: string }).actionDigest === digest;
    },
    ...overrides,
  };
  const config = {
    encoder: new NovaNeoEncoder({ dimensions: 64, normalize: true }),
    stigmergy: new StigmergyV5(), etch: new HolographicEtch(), platform: 'test',
    dispatch: jest.fn(async () => { calls.push('dispatch'); return 'ok'; }),
  };
  const adapter = new GenericProductionAdapter({ ...config, actionPolicy: policy });
  return { calls, store, config, adapter };
}

it('orders checks, returns an auditable receipt and denies duplicate action IDs', async () => {
  const { calls, store, adapter, config } = fixture();
  const input = request();
  const pending = adapter.generate(input);
  input.payload.target = 'production';
  const result = await pending;
  expect(calls).toEqual(['review', 'retain', 'read', 'authorize', 'dispatch']);
  expect(config.dispatch).toHaveBeenCalledWith(expect.objectContaining({
    request: expect.objectContaining({ payload: { target: 'staging' } }),
  }));
  expect(verifyReceipt(result.actionReceipt!).valid).toBe(true);
  expect(result.actionReceipt?.root).toBe(store.get('op1')?.root);
  expect(result.actionReceipt?.root).not.toBe(result.merkleRoot);
  expect(result.actionReceipt?.claim).toMatchObject({ evidenceCount: 1 });
  await expect(adapter.generate(request())).rejects.toThrow(/rejected/);
  expect(config.dispatch).toHaveBeenCalledTimes(1);
});

it.each(['contested', 'requires_human_review', 'ratified'] as const)(
  'blocks unresolved evidence or upstream status %s', async upstreamStatus => {
    const { adapter, calls } = fixture({ async review() {
      return { actionId: 'op1', evidence: upstreamStatus === 'ratified' ? [generated] : [observed], upstreamStatus };
    } });
    await expect(adapter.generate(request())).rejects.toThrow(/Guardian/);
    expect(calls).toEqual(['escalate']);
  },
);

it.each([
  { readRoot: async () => '' },
  { readRoot: async () => 'f'.repeat(64) },
  { retain: async () => { throw new Error('outage'); } },
  { authorize: async () => false },
])('fails closed when retention or authorization fails', async overrides => {
  const { adapter, config } = fixture(overrides);
  await expect(adapter.generate(request())).rejects.toThrow();
  expect(config.dispatch).not.toHaveBeenCalled();
});

it('enforces the deployment flag and rejects skipped Etches before dispatch', async () => {
  const { config, adapter, calls } = fixture();
  expect(() => new GenericProductionAdapter({ ...config, consequential: true })).toThrow(/policy/);
  const prior = process.env.MCOP_CONSEQUENTIAL;
  try {
    process.env.MCOP_CONSEQUENTIAL = '1';
    expect(() => new GenericProductionAdapter(config)).toThrow(/policy/);
    await expect(adapter.generate({ ...request(), styleContext: [0] })).rejects.toThrow(/Etch/);
    expect(calls).toEqual([]);
  } finally {
    if (prior === undefined) delete process.env.MCOP_CONSEQUENTIAL;
    else process.env.MCOP_CONSEQUENTIAL = prior;
  }
});

it('requires conditional HTTPS creation and verifies the stored record on readback', async () => {
  const { adapter } = fixture();
  const { actionReceipt } = await adapter.generate(request());
  const client = new ReceiptCustodian('https://custodian.example/receipts', 'test');
  const mock = jest.spyOn(globalThis, 'fetch');
  try {
    mock.mockResolvedValueOnce(new Response(null, { status: 412 }));
    expect(await client.retain('op1', actionReceipt!)).toBe(false);
    expect(mock.mock.calls[0][1]?.headers).toMatchObject({ 'If-None-Match': '*' });
    mock.mockResolvedValueOnce(Response.json(actionReceipt));
    expect(await client.readRoot('op1')).toBe(actionReceipt?.root);
    mock.mockResolvedValueOnce(Response.json(actionReceipt));
    await expect(client.readRoot('wrong')).rejects.toThrow(/Invalid/);
  } finally {
    mock.mockRestore();
  }
});

it('stops on a human veto before contacting a reviewer or vendor', async () => {
  const { adapter, calls } = fixture();
  await expect(adapter.generate({ ...request(), humanFeedback: { veto: true } })).rejects.toThrow(/veto/);
  expect(calls).toEqual([]);
});
