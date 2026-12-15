import {
  HolographicEtch,
  NovaNeoEncoder,
  StigmergyV5,
  SynthesisProvenanceTracer,
} from '../core';

function freshTracer() {
  const encoder = new NovaNeoEncoder({ dimensions: 16, normalize: true });
  const stigmergy = new StigmergyV5({ resonanceThreshold: 0 });
  const etch = new HolographicEtch({ confidenceFloor: -1 });
  return new SynthesisProvenanceTracer(encoder, stigmergy, etch);
}

describe('SynthesisProvenanceTracer', () => {
  it('produces a Merkle-chained event log with four stages per synthesis', () => {
    const tracer = freshTracer();
    const result = tracer.synthesize('hello triad');
    const stages = result.events.map((e) => e.stage);
    expect(stages).toEqual(['encode', 'trace', 'etch', 'synthesize']);
    for (let i = 1; i < result.events.length; i++) {
      expect(result.events[i].parentHash).toBe(result.events[i - 1].hash);
    }
  });

  it('verify() returns ok for untampered chains', () => {
    const tracer = freshTracer();
    tracer.synthesize('alpha');
    tracer.synthesize('beta');
    expect(tracer.verify()).toEqual({ ok: true });
  });

  it('verify() detects tampering', () => {
    const tracer = freshTracer();
    tracer.synthesize('alpha');
    const events = tracer.getEvents();
    events[1].details.tampered = true;
    expect(tracer.verify().ok).toBe(false);
  });

  it('root advances after every synthesize call', () => {
    const tracer = freshTracer();
    const a = tracer.synthesize('one').root;
    const b = tracer.synthesize('two').root;
    expect(a).not.toBe(b);
    expect(tracer.getRoot()).toBe(b);
  });

  it('replays a byte-identical root and event chain after the wall clock moves', async () => {
    const run = () => {
      const tracer = freshTracer();
      return ['alpha', 'beta'].map((input) => tracer.synthesize(input, { note: 'replay' }));
    };
    const first = run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = run();

    expect(second.map((result) => result.root)).toEqual(first.map((result) => result.root));
    expect(second.map((result) => result.events.map((event) => event.hash))).toEqual(
      first.map((result) => result.events.map((event) => event.hash)),
    );
    expect(second.map((result) => result.events.map((event) => event.parentHash))).toEqual(
      first.map((result) => result.events.map((event) => event.parentHash)),
    );
    expect(second.map((result) => result.events.map((event) => event.details))).toEqual(
      first.map((result) => result.events.map((event) => event.details)),
    );
    expect(second.map((result) => result.etchHash)).toEqual(first.map((result) => result.etchHash));
    expect(second.map((result) => result.resonance.traceId)).toEqual(
      first.map((result) => result.resonance.traceId),
    );
    expect(first[0].events.every((event) => event.seal === 'mcop-provenance-event/2')).toBe(true);
    expect(first[0].events.map((event) => event.index)).toEqual([0, 1, 2, 3]);
    expect(first[1].events.map((event) => event.index)).toEqual([4, 5, 6, 7]);
    expect(first[0].events[0].timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});
