import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const repoRoot = path.resolve(__dirname, '../..');
const canonicalPackageVersion = '2.4.0';
const canonicalNode = '22.23.3';
const desktopPackagerNodeRange = '>=22.22.3 <25';
const canonicalPnpm = '9.15.0';
const canonicalNodeImage =
  'node:22.23.3-bookworm-slim@sha256:43ac6c60b8f89723f746e8a92ce91abd5017e627ce1ddfe4238355d3a30b772c';

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

describe('audit remediation baseline', () => {
  it('keeps root and core package metadata on the same release line', () => {
    const rootPackage = JSON.parse(read('package.json')) as { version?: string };
    const corePackage = JSON.parse(read('packages/core/package.json')) as { version?: string };
    const coreLock = JSON.parse(read('packages/core/package-lock.json')) as {
      version?: string;
      packages?: Record<string, { version?: string }>;
    };

    expect(rootPackage.version).toBe(canonicalPackageVersion);
    expect(corePackage.version).toBe(canonicalPackageVersion);
    expect(fs.existsSync(path.join(repoRoot, 'package-lock.json'))).toBe(false);
    expect(read('pnpm-lock.yaml')).toContain('lockfileVersion:');
    expect(coreLock.version).toBe(canonicalPackageVersion);
    expect(coreLock.packages?.['']?.version).toBe(canonicalPackageVersion);
  });

  it('matches development types to the pinned runtime and accepts the watch options', () => {
    const root = JSON.parse(read('package.json'));
    const core = JSON.parse(read('packages/core/package.json'));
    const nodeTypes = root.devDependencies['@types/node'];
    expect(nodeTypes.split('.')[0]).toBe(read('.nvmrc').trim().split('.')[0]);
    expect(core.devDependencies['@types/node']).toBe(nodeTypes);
    const args = root.scripts['typecheck:watch'].split(/\s+/).slice(1);
    const parsed = ts.parseCommandLine(args);
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.options.watch).toBe(true);
    expect(parsed.options.preserveWatchOutput).toBe(true);
  });

  it('pins the canonical Node and pnpm runtime across repo entry points', () => {
    const rootPackage = JSON.parse(read('package.json')) as {
      engines?: Record<string, string>;
      packageManager?: string;
    };

    expect(rootPackage.engines?.node).toBe(desktopPackagerNodeRange);
    expect(rootPackage.packageManager).toBe(`pnpm@${canonicalPnpm}`);
    expect(read('.nvmrc').trim()).toBe(canonicalNode);

    expect(read('Dockerfile')).toContain(`ARG NODE_IMAGE=${canonicalNodeImage}`);
    expect(read('examples/reproducible-benchmark/Dockerfile')).toContain(`FROM ${canonicalNodeImage} AS toolchain`);

    expect(read('README.md')).toContain(`Node ${canonicalNode} + pnpm ${canonicalPnpm}`);
    expect(read('CONTRIBUTING.md')).toContain(`Node.js ${canonicalNode}`);
    expect(read('CONTRIBUTOR_ONBOARDING.md')).toContain(`Node.js ${canonicalNode}`);

    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain(`node-version: [${canonicalNode}]`);
    expect(ci).toContain(`node-version: ${canonicalNode}`);
    expect(ci).toContain(`node-version: '${canonicalNode}'`);

    expect(read('.github/actions/setup-project/action.yml')).toContain(`default: '${canonicalNode}'`);
    expect(read('.github/workflows/cypress.yml')).toContain(`node-version: '${canonicalNode}'`);
    expect(read('.github/workflows/lighthouse.yml')).toContain(`node-version: ${canonicalNode}`);
    expect(read('.github/workflows/pr-checklist.yml')).toContain(`node-version: ${canonicalNode}`);
  });

  it('treats high-severity dependency advisories as the audit gate', () => {
    const rootPackage = JSON.parse(read('package.json')) as {
      scripts?: Record<string, string>;
    };

    expect(rootPackage.scripts?.['deps:check']).toContain('pnpm run deps:audit');
    expect(rootPackage.scripts?.['deps:audit']).toContain('--audit-level=high');

    for (const relativePath of [
      '.github/workflows/ci.yml',
      'justfile',
      'scripts/audit-repo-claims.sh',
      'CONTRIBUTING.md',
    ]) {
      const text = read(relativePath);
      expect(text).toContain('pnpm run deps:audit');
      expect(text).not.toContain('--audit-level=moderate');
    }
  });

  it('documents SBOM generation as an active release control and avoids placeholder security contacts', () => {
    const securityPolicy = read('SECURITY.md');

    expect(securityPolicy).toContain('CycloneDX SBOM generation and schema validation are active release controls');
    expect(securityPolicy).toContain('/security/advisories/new');
    expect(securityPolicy).not.toContain('SBOM generation for releases (planned)');
    expect(securityPolicy).not.toContain('example.com');
  });
});
