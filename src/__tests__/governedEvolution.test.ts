/** @jest-environment node */
// All studies, raters and operators here are simulated to exercise the control flow.
import {
  canonicalDigest, DEFAULT_NOVA_EVOLVE_CONFIG as baseline, HolographicEtch, NovaEvolveTuner,
  StigmergyV5, verifyReceipt, type NovaEvolveMetaTuneContext, type ReasoningReceipt,
} from '../core';
import {
  EvolutionGate, HeldOutVault, sealPreRegistration, type EvolutionPolicy,
  type EvolutionStudy, type BlindedItem, type EfficacyReport,
} from '../efficacy';

const now = () => new Date('2026-06-02T00:00:00Z');
const earlier = () => new Date('2026-06-01T00:00:00Z');
const deps = () => ({ etch: new HolographicEtch(), stigmergy: new StigmergyV5() });

function trial(n = 25) {
  const tasks = Array.from({ length: n }, (_, i) => ({ id: 'private-id-' + i, prompt: { index: i } }));
  const vault = new HeldOutVault(tasks, 'test-salt');
  const sealed = sealPreRegistration({
    hypothesis: 'A bounded change improves the rubric score.', primaryMetric: 'quality',
    rubric: { min: 1, max: 7, description: 'quality' },
    reliability: { metric: 'interval', floor: 0.667 },
    decisionRule: {
      sampling: 'paired-tasks', direction: 'treatment-greater', minCliffsDelta: 0.33, ciLevel: 0.95, bootstrapResamples: 500, seed: 42,
    },
    heldOutCommitment: vault.commitment, analysisPlan: 'One attempt per cohort.',
  }, { now: earlier });
  const store = new Map<string, ReasoningReceipt>();
  const calls: string[] = [];
  const reports: EfficacyReport[] = [];
  const proteome = { homeostasis: baseline.homeostasis, mutationTemperature: baseline.mutationTemperature };
  const panel = ['first', 'second'].map(id => ({
    id, origin: 'independent' as const,
    rate(item: BlindedItem): number | null { return Number(item.output.content); },
  }));
  const study: EvolutionStudy = {
    vault, capability: vault.issueCapability(), sealed, raters: panel,
    run(config, task) {
      const score = config.homeostasis > 0.5 ? 6 : 2;
      config.homeostasis = 0;
      return { taskId: task.id, content: score };
    },
  };
  const policy: EvolutionPolicy = {
    target: 'test/solver@v1', nextStudy: () => study, now,
    async archive(report) { reports.push(report); calls.push('archive'); return true; },
    actions: {
      async review(digest, action) {
        calls.push('review');
        expect(canonicalDigest(action)).toBe(digest);
        expect(action.target).toBe('test/solver@v1');
        expect(JSON.stringify(action)).not.toContain('private-id-');
        action.candidate.homeostasis = 1;
        return {
          actionId: 'apply', upstreamStatus: 'ratified',
          evidence: [{ retrieverName: 'audit', similarity: 1, evidence: {
            content: 'Independent review complete', origin: 'independent', source: 'lab', weight: 0.9,
          } }],
        };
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
        expect(proteome.homeostasis).toBe(0.5);
        expect(store.get(id)!.root).toBe(root);
        expect(store.get(id)!.claim).toMatchObject({ actionDigest: digest });
        return true;
      },
    },
  };
  const proposal = { knob: 'homeostasis' as const, delta: 0.08, rationale: 'Test a change' };
  const generate = jest.fn((context: NovaEvolveMetaTuneContext) => {
    context.currentConfig.homeostasis = 0;
    return proposal;
  });
  const inputs = { ...deps(), proteome, promotion: new EvolutionGate(policy) };
  const tuner = new NovaEvolveTuner(inputs, {}, {
    metaTuneInterval: 1, now, proposalGenerator: generate, projectedGainThreshold: 0,
  });
  return { tuner, tasks, study, panel, reports, store, policy, calls, inputs, proteome, proposal, generate };
}

it('requires a gate before writing live knobs, including after a mode change', async () => {
  const proteome = { homeostasis: 0.3, mutationTemperature: 0.6 };
  expect(() => new NovaEvolveTuner({ ...deps(), proteome, consequential: true })).toThrow(/EvolutionGate/);
  expect(() => new NovaEvolveTuner({ ...deps(), proteome, promotion: trial().inputs.promotion })).toThrow(/baseline/);
  expect(proteome).toEqual({ homeostasis: 0.3, mutationTemperature: 0.6 });
  const prior = process.env.MCOP_CONSEQUENTIAL;
  try {
    const tuner = new NovaEvolveTuner(deps(), {}, { metaTuneInterval: 1, projectedGainThreshold: 0 });
    process.env.MCOP_CONSEQUENTIAL = '1';
    await expect(tuner.maybeMetaTune()).rejects.toThrow(/EvolutionGate/);
    expect(tuner.getCurrentConfig()).toEqual(baseline);
  } finally {
    if (prior === undefined) delete process.env.MCOP_CONSEQUENTIAL;
    else process.env.MCOP_CONSEQUENTIAL = prior;
  }
});

it('binds study, result and exact action, and promotes only after authorization even with zero forecast', async () => {
  const { tuner, calls, reports, store, proteome, inputs } = trial();
  const first = tuner.maybeMetaTune([{ entropy: 0.99 }]);
  await expect(tuner.maybeMetaTune()).resolves.toBeNull();
  const decision = (await first)!;
  expect(decision.projectedGain).toBe(0);
  expect(decision.accepted).toBe(true);
  expect(decision.etchHash).toHaveLength(64);
  expect(calls).toEqual(['retain', 'read', 'retain', 'read', 'archive', 'review', 'retain', 'read', 'authorize']);
  expect(reports[0].effect.bootstrap.sampling).toBe('paired-tasks');
  expect(reports[0].effect.n).toEqual({ treatment: 25, control: 25, raters: 2 });
  const [study, result, auth] = Array.from(store.values());
  for (const receipt of store.values()) expect(verifyReceipt(receipt).valid).toBe(true);
  expect(study.claim).toMatchObject({ target: 'test/solver@v1' });
  expect(result.claim).toMatchObject({ studyRoot: study.root, reportMerkleRoot: reports[0].reportMerkleRoot });
  expect(auth.claim).toMatchObject({
    kind: 'mcop-evolution/v1', studyRoot: study.root, resultRoot: result.root,
    candidateDigest: canonicalDigest(tuner.getCurrentConfig()), baselineDigest: canonicalDigest(baseline),
  });
  expect(decision.assessment?.actionReceipt).toEqual(auth);
  const substituted = { ...auth, claim: { ...(auth.claim as object), candidateDigest: canonicalDigest(baseline) } };
  expect(verifyReceipt(substituted).valid).toBe(false);
  expect(JSON.stringify(inputs.stigmergy.getRecent(5))).not.toContain('private-id-');
  decision.newConfig.homeostasis = 1;
  tuner.getMetaDecisions()[0].newConfig.homeostasis = 1;
  expect(tuner.getCurrentConfig().homeostasis).toBeCloseTo(0.58);
  expect(tuner.getMetaDecisions()[0].newConfig.homeostasis).toBeCloseTo(0.58);
  expect(proteome.homeostasis).toBeCloseTo(0.58);
  expect(tuner.getMetaDepth()).toBe(1);
});

it('keeps losing results, refuses cohort replay and never promotes on a favorable projection', async () => {
  const { tuner, study, calls, reports, store, proteome } = trial();
  study.run = (_, task) => ({ taskId: task.id, content: 3 });
  const decision = (await tuner.maybeMetaTune())!;
  expect(decision.projectedGain).toBeGreaterThan(0);
  expect(decision.accepted).toBe(false);
  expect(reports[0].verdict).toBe('not-supported');
  expect(store.size).toBe(2);
  await expect(tuner.maybeMetaTune()).rejects.toThrow(/Custodian rejected/);
  expect(reports).toHaveLength(1);
  expect(calls).not.toContain('review');
  expect(tuner.getMetaDepth()).toBe(0);
  expect(proteome.homeostasis).toBe(0.5);
});

it('withholds judgment when one rater abstains on even a single output', async () => {
  const { tuner, calls, panel, reports } = trial();
  let count = 0;
  panel[1].rate = item => count++ === 0 ? null : Number(item.output.content);
  expect((await tuner.maybeMetaTune())?.accepted).toBe(false);
  expect(reports[0].verdict).toBe('inconclusive');
  expect(reports[0].reliability.meetsFloor).toBe(false);
  expect(reports[0].effect.n).toMatchObject({ treatment: 24, control: 24 });
  expect(calls).toContain('escalate');
  expect(calls).not.toContain('authorize');
});

it.each(['identity', 'synthetic', 'wrong-direction', 'seal', 'sample', 'floor', 'late', 'unpaired'])(
  'rejects an inadmissible study before generation (%s)', async fault => {
    const { tuner, study, calls, panel, generate } = trial(fault === 'sample' ? 24 : 25);
    if (fault === 'identity') panel[1].id = ' First ';
    if (fault === 'synthetic') Object.assign(panel[1], { origin: 'synthetic' });
    if (fault === 'wrong-direction') study.sealed.protocol.decisionRule.direction = 'control-greater';
    if (fault === 'unpaired') delete study.sealed.protocol.decisionRule.sampling;
    if (fault === 'floor') study.sealed.protocol.reliability.floor = 0.2;
    if (fault !== 'seal') study.sealed = sealPreRegistration(study.sealed.protocol, { now: fault === 'late' ? now : earlier });
    else study.sealed.preRegistrationHash = '0'.repeat(64);
    await expect(tuner.maybeMetaTune()).rejects.toThrow(/Invalid independent/);
    expect(generate).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  },
);

it('checks context before generation and checks the proposal before evaluation', async () => {
  const { tuner, proposal, generate, calls } = trial();
  await expect(tuner.maybeMetaTune([{ merkleRoot: 'private-id-3' }])).rejects.toThrow(/leakage/);
  expect(generate).not.toHaveBeenCalled();
  proposal.rationale = 'private-id-9';
  await expect(tuner.maybeMetaTune()).rejects.toThrow(/leakage/);
  expect(calls).toEqual(['escalate', 'escalate']);
});

it.each(['study', 'result', 'action', 'archive', 'synthetic', 'contested', 'denied', 'drift', 'wrong-task'])(
  'fails closed on %s', async fault => {
    const { tuner, policy, calls, study, proteome } = trial();
    const { actions } = policy;
    const read = actions.readRoot;
    const review = actions.review;
    actions.readRoot = async id => {
      if ((fault === 'action' && id === 'apply') || id.startsWith('nova-' + fault + '-')) return 'a'.repeat(64);
      return read(id);
    };
    if (fault === 'archive') policy.archive = async () => false;
    if (fault === 'wrong-task') study.run = () => ({ taskId: 'wrong', content: 7 });
    actions.review = async (digest, action) => {
      const response = await review(digest, action);
      if (fault === 'synthetic') response.evidence[0].evidence.origin = 'synthetic';
      if (fault === 'contested') response.upstreamStatus = 'contested';
      return response;
    };
    if (fault === 'denied' || fault === 'drift') {
      actions.authorize = async () => {
        if (fault === 'drift') proteome.mutationTemperature = 0.1;
        return fault !== 'denied';
      };
    }
    await expect(tuner.maybeMetaTune()).rejects.toThrow();
    if (fault === 'synthetic' || fault === 'contested') expect(calls).toContain('escalate');
    expect(calls).not.toContain('authorize');
    expect(proteome.homeostasis).toBe(0.5);
    expect(tuner.getCurrentConfig()).toEqual(baseline);
    expect(tuner.getMetaDepth()).toBe(0);
    expect(tuner.getMetaDecisions()).toEqual([]);
  },
);

it('keeps per-judge copies separate and blinds assignment order', async () => {
  const { tasks, study, panel, tuner } = trial();
  const orders: string[][] = [[], []];
  tasks[0].prompt.index = 999;
  study.run = (config, task) => {
    const prompt = task.prompt as { index: number };
    expect(prompt.index).toBeLessThan(25);
    prompt.index = 999;
    return { taskId: task.id, content: config.homeostasis > 0.5 ? 6 : 2, arm: 'spoiler' };
  };
  panel.forEach((judge, i) => {
    judge.rate = item => {
      expect(item.output).not.toHaveProperty('arm');
      expect(item.task.prompt).not.toEqual({ index: 999 });
      item.task.prompt = { index: 999 };
      orders[i].push(item.handle);
      return Number(item.output.content);
    };
  });
  expect((await tuner.maybeMetaTune())?.accepted).toBe(true);
  expect(orders[0]).not.toEqual(orders[1]);
  expect([...orders[0]].sort()).toEqual([...orders[1]].sort());
});

it('never consumes a cohort or a depth step for unchanged or nonfinite proposals', async () => {
  const { tuner, calls, proposal } = trial();
  proposal.delta = 0;
  expect((await tuner.maybeMetaTune())?.accepted).toBe(false);
  proposal.delta = NaN;
  await expect(tuner.maybeMetaTune()).rejects.toThrow(/finite/);
  expect(tuner.getMetaDepth()).toBe(0);
  expect(calls).toEqual([]);
});

it('stops at the Etch floor before spending the study or asking for approval', async () => {
  const { inputs, calls, generate } = trial();
  const etch = new HolographicEtch({ confidenceFloor: 1 });
  const tuner = new NovaEvolveTuner({ ...inputs, etch }, {}, { metaTuneInterval: 1, proposalGenerator: generate });
  await expect(tuner.maybeMetaTune()).rejects.toThrow(/Etch floor/);
  expect(calls).toHaveLength(0);
  expect(tuner.getMetaDepth()).toBe(0);
  expect(tuner.getCurrentConfig()).toEqual(baseline);
});

it('blocks empty or out-of-range judgments without inventing agreement', async () => {
  const { tuner, panel, reports, calls } = trial();
  panel[0].rate = () => null;
  panel[1].rate = () => 99;
  expect((await tuner.maybeMetaTune())?.accepted).toBe(false);
  expect(reports[0].verdict).toBe('inconclusive');
  expect(reports[0].effect.n).toEqual({ treatment: 0, control: 0, raters: 2 });
  expect(calls).not.toContain('authorize');
});

it('never binds the tuner or its gate as the generator receiver', async () => {
  const { inputs, proposal } = trial();
  const receivers: unknown[] = [];
  const tuner = new NovaEvolveTuner(inputs, {}, {
    metaTuneInterval: 1,
    proposalGenerator: function(this: unknown) {
      receivers.push(this);
      return { ...proposal, delta: 0 };
    },
  });
  await tuner.maybeMetaTune();
  expect(receivers).toEqual([undefined]);
});
