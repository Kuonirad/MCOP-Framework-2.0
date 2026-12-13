# MCOP Reference

This standalone Node function serves public test cases and read-only digest checks at `POST /mcp`. It has no network dependencies at runtime. The static web interface uses the same tools. The separate local plugin runs the Python triad and Guardian on user-selected events and evidence.

## Reproduce

In this directory use Node 22 or 24 to run `node prepare.mjs` then `node --test test.mjs`. The preparation step reads the repository fixtures, checks 1,000 canonical digests and 320 tree roots and proof paths, and writes the untracked `lib/vectors.json`. Do this before packaging. If the reference corpus changes, also update the source revision in `lib/tools.js` and pin new expected results.

The walkthrough MP4 is a deployment asset. The source tree contains its HTML page and full transcript. Before deploying, stage the video from the existing public release or a saved copy and verify the SHA-256 below. Run this from `services/mcop-reference` after source checks.

```sh
(
  set -eu
  video=$(mktemp)
  trap 'rm -f "$video"' EXIT
  curl -fsS https://mcop-reference.vercel.app/walkthrough.mp4 -o "$video"
  printf '%s  %s\n' d50bf28f9fe74d46c128bd32007d6367fa0689e260e4657a6e93955995b7374a "$video" | sha256sum -c -
  install -m 0644 "$video" public/walkthrough.mp4
)
```

Deploy only `api/`, `lib/` (including the generated JSON), `public/`, `package.json` and `vercel.json` as a plain Node Vercel project. Keep the web origin in `api/mcp.js` synchronized with the public hostname. If a directory verification challenge is required, serve the portal-provided public token as plain text at the exact challenge URL in the deployment. Keep it out of the plugin ZIP.

## Boundaries

All tools are read-only and require no sign-in. Reference case indices start at zero. Trace differences start at one. Proof checks start from an RFC 6962 leaf hash, including the leaf domain prefix in the preimage. A reference digest must be trusted separately. The service has no account, database or third-party retrieval. Do not pass raw logs, private hashes or evidence to the service.

The reference corpus and adapted algorithms come from MCOP Framework under the repository license. See the root LICENSE and NOTICE.md.

## Use the connected plugin

Open the [reference checker](https://mcop-reference.vercel.app/) or [watch the walkthrough with transcript](https://mcop-reference.vercel.app/walkthrough.html). A client that supports remote MCP can connect directly to `https://mcop-reference.vercel.app/mcp` with Streamable HTTP and no authentication. The three server tools are available over that connection. The complete plugin ZIP also includes the Python workflows.

| Tool | Example | Expected result |
| --- | --- | --- |
| `replay_mcop_fixture` | Canonical case 7 | A matching digest beginning with `f76eb37c` |
| `verify_mcop_path` | Tree case 1 root and tree case 2 proof and root | One right sibling reconstructs the expected root |
| `compare_mcop_traces` | Compare [canonical 7, tree 2] with [canonical 7, tree 1] using their roots | First difference at step 2 |

## Build and check the plugin ZIP

Run these commands at the repository root. The ZIP builder reuses the checked local modules and overlays the connected manifest, public privacy link, server configuration and reference workflow.

```sh
python3 -B mcop_package/tests/test_mcop_plugin.py
python3 -B scripts/mcop_plugin/test_hosted.py
python3 -B scripts/mcop_plugin/hosted_build.py
node services/mcop-reference/prepare.mjs
node --test services/mcop-reference/test.mjs
```

The connected archive is `dist/mcop-reference-1.0.0.zip`. The offline [MCOP Framework plugin](../../plugins/mcop/README.md) has its own release identity. The [connected manifest](../../scripts/mcop_plugin/hosted/plugin.json) includes five positive and three negative test cases. The walkthrough URL is entered separately on OpenAI Platform. Verify that its examples still match the release before submitting updates. Do not commit the deployment verification file.

## Install the connected version locally in Codex

Use an empty export directory and a CLI with plugin support. Run from the repository root. This creates a local marketplace from exactly the files in the connected ZIP. The export command stops if its marketplace directory already exists.

```sh
python3 -B scripts/mcop_plugin/hosted_build.py --marketplace
codex plugin marketplace add ./dist/mcop-reference-1.0.0-marketplace
codex plugin add mcop-reference@kullailabs-reference
codex plugin list --marketplace kullailabs-reference --json
```

Start a fresh session and ask “Replay MCOP canonical JSON case 7 and show the reference digest.” Only the connected release includes access to the hosted tools. The offline marketplace entry remains available as `mcop@kullailabs`.
