# MCOP Framework plugin

Use the MCOP deterministic triad to replay a list of decisions and Guardian to check the evidence behind a claim. The two skills run without a network connection or an MCOP account. Their scripts require a host with Python 3.10 or later. This package does not start the separate MCP memory server or retain cross-session state.

## Try it

From a checkout containing this directory, run the following commands at the repository root with a Codex CLI that supports plugins.

```sh
codex plugin marketplace add .
codex plugin add mcop@kullailabs
codex plugin list --marketplace kullailabs --json
```

Start a new session. Select MCOP Framework and try either prompt.

> Record these decisions and return the exact input and receipt. Step 1 had context “Build passed” and decision “Stage it”. Step 2 had context “Smoke tests failed” and decision “Pause the rollout”. Now change only the second decision to “Roll back” and replay against the original receipt.

> Audit the claim “The build is ready”. The test log supports it with weight 0.8. The deployment log contradicts it. Explain why the decision needs review.

For the first example, use the IDs "1" and "2" and the exact capitalization above. The v2 root is `26facddb5b4ebd225b7e4d3f199d1975f0f575c745d68e748179295bc3a9983d`. Replay should report a difference at step 2. In the second example, the support weight clears Guardian's 0.70 threshold. The conflicting log still holds the claim for review.

## What the checks establish

| Workflow | Input | Output | Limit |
| --- | --- | --- | --- |
| [Trace replay](skills/trace-replay/SKILL.md) | Ordered IDs, contexts, decisions and an optional prior receipt | Trace hashes, Etch outcomes, final root or first difference | A separately retained root helps detect replacement of both log and receipt. No identity or time attestation. |
| [Evidence audit](skills/evidence-audit/SKILL.md) | Claims, source labels, stances and explicit support weights | Grounding index, Guardian verdict and review flags | Scores depend on supplied weights. No automatic fact checking or source retrieval. |

## Trace receipts

The plugin writes `mcop-trace-v2` receipts using the unchanged MCOP protocol 2.4.0 kernel. Each step encodes context and decision independently in 32 normalized dimensions. The kernel compares their mean component product (`normalized_delta`) with `confidence_floor` (0.0). The separate `confidence` value is the adaptive score from 0 to 1 immediately before the write. A positive adaptive score can accompany a negative delta.

| Condition | `status` | `etch` | `reason` |
| --- | --- | --- | --- |
| Delta at or above the floor | `ETCHED` | 64 lowercase hexadecimal characters | `null` |
| Delta below the floor | `SKIPPED_ETCh` | `null` | `skipped-low-confidence` |

For example, the context “Build passed” and decision “Pause the rollout” produce a delta of approximately −0.003575 and an adaptive score of approximately 0.574285. Replay confirms that MCOP skipped this write. The decision still contributes a trace to the chain. Keep the full precision of all receipt fields.

Stigmergy v5 binds the ID, vectors, weight, format, protocol, complete outcome and previous trace into each trace digest. The receipt omits raw text and time. Verification recomputes the ordered outcomes and checks every row and the final root. Keep the source log and a trusted copy of the root separately.

**Migration.** Existing valid `mcop-trace-v1` receipts verify with their original roots. An old empty digest lacks an explicit skip record and remains invalid. Preserve the original as evidence. Recording the original steps again creates a distinct v2 receipt with a new root. Never substitute it for the historical receipt.

Read the [privacy notice](PRIVACY.md) before sharing sensitive logs. Use [GitHub issues](https://github.com/Kuonirad/MCOP-Framework-2.0/issues) for support with synthetic examples.

## Reproduce a release

From the repository root, run the following commands.

```sh
python3 -B mcop_package/tests/test_mcop_plugin.py
python3 -B scripts/mcop_plugin/build.py
```

The builder prints a SHA-256 digest and the path to the ZIP under `dist/`. Submit only this ZIP through the [OpenAI plugin dashboard](https://platform.openai.com/plugins) using a verified identity. Review the automated checks and policy attestations. Publication is a separate step after approval. The portal currently does not allow adding an MCP server to a skills-only listing later. Review that choice before submitting in the [submission guide](https://developers.openai.com/plugins/deploy/submission).

The marketplace copies this directory in isolation. Keep the four Python files under the two `scripts/kernel/` directories byte-equivalent to their counterparts under `mcop_package/mcop/`. The build checks these files, the root license and notice, and the pinned canonicalization library. On an intentional update, copy the reviewed source files from those locations, rerun the tests and bump the plugin version for the new release.

## Attribution

- [MCOP Framework](https://github.com/Kuonirad/MCOP-Framework-2.0) by Kevin John Kull and contributors. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
- The trace skill includes the unmodified [rfc8785.py 0.1.4](https://github.com/trailofbits/rfc8785.py/tree/4d9b161f6054301d98d0566e813d020fb019ee10) runtime from Trail of Bits. See its [Apache 2.0 license](skills/trace-replay/scripts/rfc8785/LICENSE).
