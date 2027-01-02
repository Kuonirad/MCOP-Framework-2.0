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

For the first example, use the IDs "1" and "2" and the exact capitalization above. The initial root is `6bf9a211c71b7bb9646b0af2c0c6f18680c6fa959dda8bb1ec416a0718e50272`. Replay should report a difference at step 2. In the second example, the support weight clears Guardian's 0.70 threshold. The conflicting log still holds the claim for review.

## What the checks establish

| Workflow | Input | Output | Limit |
| --- | --- | --- | --- |
| [Trace replay](skills/trace-replay/SKILL.md) | Ordered IDs, contexts, decisions and an optional prior receipt | Trace hashes, Etch digests or rejection scores, final root or first difference | A separately retained root helps detect replacement of both log and receipt. No identity or time attestation. |
| [Evidence audit](skills/evidence-audit/SKILL.md) | Claims, source labels, stances and explicit support weights | Grounding index, Guardian verdict and review flags | Scores depend on supplied weights. No automatic fact checking or source retrieval. |

The `mcop-trace-v1` format uses the MCOP protocol 2.4.0 hash backend with 32 normalized dimensions. Each step encodes its context and decision independently. A nonnegative normalized dot product produces an Etch hash. A negative one leaves `etch` empty and adds a `skipped_etch` object with the `SKIPPED_ETCh` status, reason, signed delta, adaptive confidence score and zero floor. Stigmergy v5 binds the ID, vectors, weight, format, protocol and Etch decision to the previous trace. The receipt omits raw text and time.

Older receipts with an empty Etch hash and no rejection evidence are incomplete. Re-record those logs with their original inputs and store the new root separately. Receipts with only committed Etches keep their previous roots.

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
