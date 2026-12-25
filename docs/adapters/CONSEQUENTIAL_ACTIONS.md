# Consequential adapter deployments

Set `MCOP_CONSEQUENTIAL=1` in the trusted server process before it starts. Give every adapter a server-owned `actionPolicy` (Python `action_policy`). A missing policy blocks construction in this mode. Passing a policy always enables enforcement. A host can also set `consequential: true` per adapter. Request metadata cannot turn enforcement off. Ordinary local use without a flag or policy stays available.

## What changes during migration

| Input | Treatment |
| --- | --- |
| Two nonzero, equal-length vectors with both L2 norms within 0.000001 of one | Compare cosine with the configured floor, inclusive. The standard floor is 0.65. |
| Other finite, nonzero vectors of equal length | Compare the historical mean product with the floor. Compatibility wrappers can still set a different floor. |
| Empty, zero, nonfinite or mismatched vectors | Skip the Etch, including at a zero floor. A consequential dispatch requires a committed Etch and trace. |
| Independent observation | A trusted ingestion adapter supplies a nonempty source, a valid weight and `origin="independent"`. Use a stable ID when reusing a Python record. |
| Generated reasoning or missing origin | Set `origin="synthetic"` for generated material. Missing origin defaults to `unverified`. Both remain available for audit and contribute zero support. Known internal sources and reasoning types remain excluded even when mislabeled. |

For a unit vector with 64 elements, self-similarity is 1 and the historical mean product is 0.015625. Etch still records the latter in the hashed payload. Replaying an old decision with the new acceptance rule can commit a previously skipped Etch. Preserve historical receipts and the code revision that made each decision.

Python solutions expose `evidence_chain` for independent support and `audit_evidence` for excluded records. The engine limits each list separately to ten items. Hypotheses retain their complete history. The TypeScript council returns `retrievedEvidence` and `auditEvidence` separately. Its grounding is the mean of independent weights discounted by retrieval similarity. Dissent and text structure affect editorial dimensions only. The portable evidence audit requires the same explicit origin on supporting records. Reclassify historical sources only after checking their provenance. Never trust an origin label or a scalar evidence count supplied by a model.

## Action sequence

1. The adapter checks the human veto and prepares a trace and Etch. Preparation may write local memory and configured audit sinks. Keep these sinks inside the permitted audit boundary.
2. MCOP hashes a detached snapshot of the platform, request and prepared dispatch. The host reviewer receives the digest and a copy of the snapshot. Reviewers must check the exact target, operation, parameters and effective provider configuration. Use serializable requests and a stable, unique operation ID from a trusted work queue.
3. Guardian recomputes support with a minimum threshold of 0.70. The host must carry unresolved upstream decisions into review. Contested results and requests for human review invoke the escalation callback and halt. A reviewer must resolve the issue and initiate a fresh evaluation. No override bit is accepted in the request.
4. MCOP creates an action receipt that commits to the action digest, Etch and trace hashes, evidence and audit digests, and Guardian result. The custodian must create the object once and read it back independently. A missing, changed or duplicate record stops the action.
5. The authorization service must atomically consume a fresh grant for the exact operation ID, action digest and action root. It checks operator authority, scope, expiry and revocation. Only a literal positive result permits platform dispatch. A failed vendor call or denied authorization can leave a retained proposal. Reconcile that proposal before retrying. Use provider idempotency keys where supported.

The returned `actionReceipt` (Python `action_receipt`) proves what was proposed. The legacy `merkleRoot` (`merkle_root`) identifies the Etch. Retain the authorization decision and vendor outcome separately. Neither receipt establishes that the observation is true or that the vendor completed the operation.

## Configure the custodian

Use a separately administered HTTPS store with immutable retention. Grant the adapter create-only and read access. Deny overwrites, deletions and retention-policy changes. Keep credentials, retention settings and access logs outside the model and application data store. Choose and verify a retention interval that covers your audit period.

Both supplied clients request `PUT <endpoint>/<digest>.json` with `If-None-Match: *` and require HTTP 201. The digest is SHA-256 of canonical JSON containing the single field `actionId`. A fresh GET must return HTTP 200 and the complete stored receipt. Clients verify the receipt and operation ID before returning its root. An external monitor should periodically retrieve retained records, verify them against separately saved roots and alert on loss. A callback that echoes the local root defeats the trust boundary.

### TypeScript host wiring

```ts
import { GenericProductionAdapter } from './src/adapters/genericProductionAdapter';
import { ReceiptCustodian } from './src/adapters/receiptCustodian';

const custodian = new ReceiptCustodian(endpoint, token);
const adapter = new GenericProductionAdapter({
  ...triad, platform, dispatch, consequential: true,
  actionPolicy: {
    review, escalate, authorize,
    retain: custodian.retain,
    readRoot: custodian.readRoot,
  },
});
```

Supply the server's triad, provider and callbacks. The async `review(digest, action)` callback returns `{ actionId, evidence, upstreamStatus }`. Use trusted retrieval results and the upstream Guardian status. `escalate(digest, status)` must durably queue the hold. `authorize(actionId, digest, root)` talks to the independent authorization service.

### Python host wiring

```python
from mcop.adapters import ActionPolicy, HiggsfieldMCOPAdapter, ReceiptCustodian

custodian = ReceiptCustodian(endpoint, token)
policy = ActionPolicy(
    review=review, escalate=escalate, authorize=authorize,
    retain=custodian.retain, read_root=custodian.read_root,
)
adapter = HiggsfieldMCOPAdapter(client=client, consequential=True, action_policy=policy)
```

The synchronous Python reviewer returns an operation ID and a `Solution` for the supplied digest and action. A fresh Guardian checks the solution, upstream verdicts, chain summary and active chains. Python provider extensions implement `_call_platform`. Use the public `generate` method. Restrict vendor credentials to this service and prevent direct SDK or private-hook access. Arbitrary code with the same credentials can bypass the adapter.

## Commissioning checks

From the repository root run `pnpm exec jest --runInBand src/__tests__/consequential.test.ts`. In `mcop_package` run `python3 -m pytest -q tests/test_consequential.py`. These tests simulate provider and HTTPS calls. Before enabling live credentials, repeat the hold, outage, duplicate ID, wrong root, human veto and denied authorization cases against the staging custodian. Confirm zero vendor calls in every failure case. Restart the application, retrieve the original receipt using a separate read-only identity and verify its root. Confirm deletion and overwrite are denied throughout retention.
