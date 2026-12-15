# AGENTS.md

## Cursor Cloud specific instructions

### Overview

MCOP Framework 2.0 is a Next.js 15.5 + React 19 monorepo with a TypeScript core library (`packages/core/`) and a Python package (`mcop_package/`). It is stateless — no database or external infrastructure is required. All commands are documented in `package.json` scripts and the `justfile`.

### Node.js / pnpm

- `.nvmrc` names Node **22.23.3**. `package.json` `engines` allows `node >=22.22.3 <25` and `pnpm >=9`.
- pnpm **9.15.0** is pinned via `packageManager` in `package.json`. Enable it with `corepack enable && corepack prepare pnpm@9.15.0 --activate`.
- `.npmrc` sets `engine-strict=false`. pnpm warns when Node or pnpm is outside that `engines` range and still installs.
- Use `COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm install` (not `--frozen-lockfile`) in agent environments; the lockfile variant may silently skip newly-added deps.

### Key commands (TypeScript / Next.js)

| Task | Command |
|---|---|
| Install deps | `pnpm install` |
| Dev server | `pnpm dev` (Turbopack, port 3000) |
| Lint | `pnpm lint` |
| Typecheck | `pnpm typecheck` |
| Tests | `pnpm test -- --runInBand` |
| Build | `pnpm build` |
| Full verify | `pnpm verify` (lint + typecheck + test + SBOM) |

### Key commands (Python `mcop_package/`)

| Task | Command |
|---|---|
| Install | `pip install -e './mcop_package[dev]'` |
| Parity runtime | `pnpm parity:deps` (hash-pinned `rfc8785` for `pnpm parity:check`) |
| Tests | `cd mcop_package && python3 -m pytest -q` |
| CLI | `mcop --help` |
| Self-audit | `pnpm self:audit` (resolves `python3`, then `python`) |

### Dev server caveats

- `pnpm dev` starts a Turbopack dev server on port 3000. Client hydration may fail in headless/VM environments due to a known Next.js 15.5 Turbopack runtime issue (`Error: Connection closed`). This is an upstream issue, not a repo bug. See `.agents/skills/testing-frontend/SKILL.md` for the accepted workaround: use `pnpm test -- --runInBand` (jsdom) as the canonical client-component correctness gate, and SSR HTML inspection (`curl localhost:3000`) for LCP/rendering verification.
- The `/api/health` endpoint returns `{"status":"ok","timestamp":"..."}` and is a quick way to confirm the server is running.
- The Dialectical Studio is at `/dialectical`.

### Testing notes

- Jest 30+ uses `--testPathPatterns` (plural). The singular `--testPathPattern` was **removed** and will error.
- `pnpm test -- --runInBand` is the Jest suite and the canonical client-component gate (jsdom). The count moves as tests are added; do not treat a historical total as the expected number. A few suites are skipped on purpose.
- Python tests live in `mcop_package/` (`python3 -m pytest -q` from that directory). No external services are required, and the count moves with the suite.
- Cypress e2e tests exist but are exploratory/non-blocking (hydration issue in headless environments). See the testing-frontend skill for details.

### Python path note

`pip install` in agent environments installs to `~/.local/bin` which may not be on PATH. Use `python3 -m pytest` instead of bare `pytest` to avoid PATH issues.

### pnpm version workaround

The VM ships with pnpm **10.x** globally (`npm install -g pnpm`). Because `packageManager` in `package.json` specifies `pnpm@9.15.0`, pnpm 10's auto-manage feature will try to download 9.15.0. If the download fails (e.g. network restrictions), set `manage-package-manager-versions=false` globally:

```bash
pnpm config set manage-package-manager-versions false --global
```

After this, the global pnpm 10.x will be used directly, which is compatible with the lockfile. If corepack has removed the `pnpm` bin shim (after `corepack disable`), re-link it:

```bash
ln -sf ../lib/node_modules/pnpm/bin/pnpm.cjs /home/ubuntu/.nvm/versions/node/v22.23.3/bin/pnpm
```

### TLS network restrictions in Cloud Agent VMs

Some Cloud Agent sessions restrict outbound HTTPS to only `github.com` / `api.github.com`. In that case `pnpm install` and `pip install` from their default registries will fail with `ECONNRESET` during the TLS handshake. Workarounds:

- **Python packages**: install from GitHub sources via `pip install --no-build-isolation --no-deps "git+https://github.com/OWNER/REPO.git@TAG"`.
- **Node packages**: no reliable workaround exists for the npm registry; retry `pnpm install` and it will succeed when the network allows full HTTPS.
