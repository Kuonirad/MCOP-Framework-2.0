<!--
SPDX-License-Identifier: Apache-2.0
Copyright (c) 2026 Kevin John Kull (Kuonirad) and KullAILABS MCOP Framework contributors
-->

# Pre-Registered, Multi-Rater, Held-Out Efficacy Program

**Module:** [`src/efficacy/`](../src/efficacy) · entry point [`runEfficacyProgram`](../src/efficacy/efficacyProgram.ts)

## Governed NOVA-EVOLVE tuning

The tuner can propose a bounded change to one setting. A consequential deployment tests the active and proposed configurations on the same unseen tasks before it can adopt that change. The gate changes runtime settings only. Model weights stay fixed.

For example, a proposed change from 0.50 to 0.58 homeostasis can have a positive forecast while producing identical answers. In that case the comparison fails, MCOP retains both study and result receipts, and the live setting stays at 0.50. A zero forecast is also possible for a candidate that improves measured outcomes. Only the independent comparison can qualify that candidate for review.

### Connect the server

Set `MCOP_CONSEQUENTIAL=1` or pass `consequential: true`. Either requires an [EvolutionGate](../src/efficacy/evolutionGate.ts). Supplying the gate also enables the protected path without the flag. The constructor checks an attached Proteome against the initial configuration without writing to it. With neither a gate nor a flag, local experiments retain projection-based tuning. A zero or clamped-away change never consumes a depth step.

The host provides the functions and live objects below. Configure a [separately administered custodian and authorization service](adapters/CONSEQUENTIAL_ACTIONS.md) first.

```ts
import { NovaEvolveTuner } from '@/core/novaEvolveTuner';
import { EvolutionGate } from '@/efficacy';
import { ReceiptCustodian } from '@/adapters/receiptCustodian';

const store = new ReceiptCustodian(endpoint, token);
const promotion = new EvolutionGate({
  target: deploymentAndModelRevision,
  nextStudy: takeSealedStudy,
  archive: storePrivateReport,
  actions: {
    review, escalate, authorize,
    retain: store.retain, readRoot: store.readRoot,
  },
});
const tuner = new NovaEvolveTuner(
  { stigmergy, etch, proteome, consequential: true, promotion },
  activeConfig,
  { proposalGenerator },
);
const decision = await tuner.maybeMetaTune(recentResults);
```

- `takeSealedStudy()` returns a pre-existing seal, vault, capability, authenticated raters and a `run(config, task)` function. Execute each system in isolation with the same resources, model revision and scoring rubric. Keep credentials, private data, evaluation outputs and active state out of the proposal generator. Use JSON-compatible values. The scan checks raw and salted task IDs in the supplied context and proposal. It cannot detect paraphrases or earlier exposure.
- `storePrivateReport(report)` must durably save the report and return true. Index it by `reportMerkleRoot`. Keep the original study, code revision, underlying ratings, evaluator assignments and output records in access-controlled storage for replay. The report contains summaries.
- `review` checks the target, baseline, candidate, depth, parent, proposal and trial bindings. Retrieve the report independently. Supply separately sourced evidence and propagate unresolved upstream Guardian decisions. The forecast cannot contribute support. The operator must authenticate sources and judges. Distinct identifiers alone cannot establish independence.
- Serialize writers per deployment. Reject a stale baseline or parent at authorization and consume a single-use grant scoped to the exact action ID, action digest and receipt root. Persist the live state and authorization outcome separately. The in-process lock covers one tuner instance. Calls during an active trial return null.

### Admission and failure behavior

These initial policy floors are engineering choices. Validate power, effect size, stopping rules and error rates on the deployment population before using them for decisions.

| Check | Required behavior |
| --- | --- |
| Pre-registration | Seal before the tuning attempt. Require at least 25 tasks, a nonempty private salt, a positive minimum Cliff's delta and a treatment-greater hypothesis. Use a fresh disjoint cohort per test. |
| Evidence | At least two distinct independently sourced judges score every output. Set `origin: 'independent'` only after verification. Standalone scoring excludes unlabelled and synthetic judges. Governed trials reject a panel containing either. Out-of-range scores and abstentions supply no rating. |
| Agreement and effect | Pooled Krippendorff's alpha must reach the sealed floor, at least 0.667. Incomplete coverage is inconclusive. Use `sampling: 'paired-tasks'`, 500 or more resamples, and confidence from 95% through 99.9%. The point estimate must reach the sealed effect threshold and the lower bound must exceed zero. The Mann–Whitney statistic is descriptive only. |
| Study receipt | Before evaluation, the custodian creates and reads back a record keyed by the salted cohort commitment. It binds the target, exact configurations, context, proposal, protocol, tasks and panel. Reject duplicate keys even on retry. A new salt or renamed tasks can change the key. The host must enforce disjointness across studies. |
| Result receipt | Every completed comparison records the verdict and report digest linked to the study. A losing candidate stays inactive. Inconclusive or invalidated results escalate. Leaked IDs halt the attempt before evaluation. |
| Action receipt | Only a supported comparison advances to Guardian. A hold escalates and stops. After ratification, retain and verify the reviewed intent before separate authorization. A retained intent can exist even when authorization fails. It cannot attest application. |
| Activation | Recheck live knobs, commit a normalized genome Etch and record the decision. Only the approved knob may change. A missing receipt, mismatched readback, failed archival, denied grant, or detected drift blocks activation. Reconcile interrupted attempts before scheduling a fresh study. |

Run `pnpm exec jest --runInBand src/__tests__/governedEvolution.test.ts` for the simulated checks. The fixture deliberately controls both scores and callbacks. A passing run demonstrates gating behavior only. Before live use, repeat the failure cases with a staging custodian, confirm restart-safe rejection of a reused study, verify observed outcomes with independent judges and rehearse recovery to the last authorized configuration.

## The four defences (threat model)

| Threat | Defence | Where |
| --- | --- | --- |
| **HARKing** — rewriting the hypothesis/decision rule after seeing results. | The whole protocol (hypothesis, rubric, reliability floor, decision rule, bootstrap seed) is canonically hashed into a **sealed pre-registration**. Results are admitted only if the seal verifies and pre-dates them. | [`preRegistration.ts`](../src/efficacy/preRegistration.ts) |
| **Train-on-test** — the optimiser sees or trains on the evaluation set. | Held-out tasks live behind a **capability-gated vault**. The vault publishes only a *salted commitment* to its membership; the contents are never derivable, and the tuner is never handed a capability. | [`isolationBarrier.ts`](../src/efficacy/isolationBarrier.ts) |
| **Silent leakage** — a held-out task slips into the trace memory the tuner *does* read. | A **leakage scan** inspects the exact Stigmergy/Etch context the tuner consumed for any held-out id (raw or salted). A hit forces `invalidated`. | `detectLeakage` |
| **Single-judge bias** — "it looked better to me." | **Multiple blinded raters** score every output; **Krippendorff's alpha** gates whether they agreed enough to adjudicate. Below the floor the verdict is `inconclusive` regardless of effect size. | [`interRaterReliability.ts`](../src/efficacy/interRaterReliability.ts) |

The program uses **Cliff's delta** for
effect size, **Hodges–Lehmann** for the location shift, a **seeded percentile
bootstrap** for the confidence interval, and **Mann–Whitney U** as a secondary
signal — all in [`statistics.ts`](../src/efficacy/statistics.ts). For paired trials each resampled task contributes both of its arm scores.
Standalone protocols that omit `sampling` retain independent arm resampling.
Reproducing a report also requires the original ratings, clock and evaluator version.

## Verdict precedence

`runEfficacyProgram` resolves the verdict in strict order, so a flaw can never
be masked by a strong effect:

1. **Protocol integrity** → `invalidated` (bad seal, commitment mismatch, or the
   pre-registration did not pre-date results).
2. **Leakage** → `invalidated`.
3. **Reliability** below the floor or incomplete coverage → `inconclusive`.
4. **Effect** vs the pre-registered rule → `supported` / `not-supported`.

## Authoring a pre-registration

```ts
import {
  HeldOutVault,
  sealPreRegistration,
  runEfficacyProgram,
} from '@/efficacy';

// 1. Build the held-out vault inside the evaluation boundary (never shared
//    with optimiser code) and take its membership commitment.
const vault = new HeldOutVault(heldOutTasks, process.env.EFFICACY_SALT!);
const capability = vault.issueCapability();

// 2. Seal the protocol BEFORE running any system or rater.
const sealed = sealPreRegistration({
  hypothesis: 'The tuned genome yields higher-quality reasoning than the v2.3 control.',
  primaryMetric: 'rubric-quality',
  rubric: { min: 1, max: 7, description: 'reasoning quality, 1 (poor) – 7 (excellent)' },
  reliability: { metric: 'interval', floor: 0.667 },   // Krippendorff's convention
  decisionRule: {
    minCliffsDelta: 0.33,                                // at least a "medium" effect
    direction: 'treatment-greater',
    ciLevel: 0.95,
    sampling: 'paired-tasks',
    bootstrapResamples: 2000,
    seed: 0xc0ffee,
  },
  heldOutCommitment: vault.commitment,
  analysisPlan: 'One analysis after all ratings. Require two scores per output.',
});

// 3. Run. The tuner is never in this call's argument list.
const report = await runEfficacyProgram({
  sealed,
  vault,
  capability,
  systems,   // ≥1 treatment + ≥1 control SystemUnderTest, blinded to raters
  raters,    // ≥2 authenticated judges with origin 'independent'
}, {
  observedTunerContext: tunerTraceStream, // scanned for leakage
});
```

The returned `EfficacyReport` is sealed with `reportMerkleRoot` and records the
`preRegistrationHash`, both alphas, the effect size with its bootstrap CI, and
any leakage findings — a complete, falsifiable artefact that can be committed
next to the positive-impact attestations.

## What comes next (the framework's named roadmap order)

This program is **advance #1** of four the framework's own analysis ranks, in
order, as the path from *provably deterministic* to *demonstrably useful*:

1. **Pre-registered, multi-rater, held-out efficacy program** — *shipped here.*
2. **Close the fast control loop** the CUDA kernels already sketch
   (`evolveScore` + `homeostasis` → a real closed loop, not an open-loop genome).
3. **Add temporal dynamics to Stigmergy** so pheromone traces decay and
   reinforce over time rather than accumulating statically.
4. **Extract a conformance spec** so the framework survives its Bus-Factor-1
   risk (see [`DUE_DILIGENCE_REGISTER.md`](./DUE_DILIGENCE_REGISTER.md)).

Advance #1 is deliberately first: until there is an efficacy signal the tuner
cannot game, the remaining three can only be measured by attestation — the very
thing this program exists to move beyond.
