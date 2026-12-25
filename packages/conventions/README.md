# @ryusenkei/conventions

Shared checks for RYUSENKEI monorepos.

| Export | What it does |
| --- | --- |
| `runAffectedCheck` | The pre-push `pnpm check`: type checks and tests only what the change affects |
| `runDepsCheck` | The dependency direction check: imports and `package.json` dependencies against the layer rules of the repository |

## Install

```sh
pnpm add -D @ryusenkei/conventions
```

Requires Node.js 24 or later.

## Pre-push check

`runAffectedCheck` runs the type checks and tests a change affects, so a push doesn't wait for the whole repository. Each repository passes its own fast checks:

```ts
// scripts/check.ts (package.json: "check": "node scripts/check.ts")
import { runAffectedCheck } from '@ryusenkei/conventions';

const results = await runAffectedCheck({
  steps: () => [
    { name: 'deps', command: 'node', args: ['scripts/deps.ts'] },
  ],
});
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
```

| Scope | What runs |
| --- | --- |
| Base | The merge base with the nearest of `origin/main` and `origin/dev/*` (fewest commits to `HEAD`), excluding the branch's own remote. A sub-issue branch is checked against its epic's `dev/*`, and a `dev/*` branch against `main` |
| Changes | Committed, uncommitted and untracked files since the base. Markdown doesn't count |
| Type check | `typecheck` of the changed packages and their dependents (`pnpm -r --filter ...<name>`), and the root `tsc` when a `.ts` file outside the packages changed. Packages that import the root `scripts/` count as changed with it |
| Tests | `vitest run --changed <base>` (tests that import a changed file) |
| Everything | `pnpm typecheck` and all tests, with `--all`, without a base, or when a root config changed (`package.json`, `pnpm-workspace.yaml`, `tsconfig*.json`, `vitest.config.*`, `mise.toml`, `.npmrc`, or `pnpm-lock.yaml` without a package's `package.json`) |

- The type check and the tests run one after the other, and `steps` run beside them. This keeps the peak memory to one heavy process tree, so parallel pushes from other worktrees fit (`concurrency` sets how many packages `tsc` checks at once, default 2).
- `--base <ref>` sets the base. `globalFiles` adds files that mean everything, and `testArgs` adds Vitest arguments such as reporters.
- Run it through `pnpm` (`pnpm check`). It starts `pnpm` from `npm_execpath` (`.js` with `node`, `.exe` directly).

The whole repository is checked with `pnpm check --all` locally before deploying.

## Dependency direction

`runDepsCheck` checks imports in the sources and the dependencies in each `package.json` against the layer rules of the repository. Each repository keeps only its rules:

```ts
// scripts/deps.ts
import { runDepsCheck } from '@ryusenkei/conventions';
import { EXCEPTIONS, RULES } from './lib/deps-rules.ts';

runDepsCheck({ rules: RULES, exceptions: EXCEPTIONS });
```

```ts
// scripts/lib/deps-rules.ts
import type { Exception, Rule } from '@ryusenkei/conventions';

export const RULES: Rule[] = [
  { name: 'core', paths: ['packages/core'], allow: [], deny: ['cloudflare:', 'node:', '@vercel/'] },
  { name: 'adapters', paths: ['packages/adapter-*'], allow: ['packages/core'] },
  { name: 'app', paths: ['apps/*'], allow: ['packages/core', 'packages/adapter-*'] },
];
export const EXCEPTIONS: Exception[] = [];
```

| Field | Meaning |
| --- | --- |
| `paths` | Paths the rule covers, from the repository root. `*` matches within one path segment. The most specific match wins |
| `allow` | Paths the covered files may import. The same rule and the same package are always allowed |
| `deny` | Prefixes of external modules the covered files may not import |
| `EXCEPTIONS` | `{ from, to }` pairs allowed despite the rules |

It reads tracked and unignored files, `.ts`/`.js` variants and `.astro` (front matter and `<script>`), and fails when a workspace package has no rule. It needs `typescript` (a peer dependency), which only this check loads.

## CI

The CI lives in toolkit as reusable workflows, so each repository only keeps the triggers:

```yaml
# .github/workflows/ci.yaml
name: CI
on:
  pull_request:
    branches: [main]
    types: [opened, synchronize, reopened, ready_for_review]
concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true
permissions:
  contents: read
jobs:
  ci:
    uses: ryusenkei-inc/toolkit/.github/workflows/reusable-ci.yaml@main
    with:
      checks: |
        pnpm lint:deps
```

- The job is skipped while the PR is a draft and runs when it is marked ready (`ready_for_review`), to save the free minutes.
- `affected: true` runs `pnpm check --base origin/<base>` ([Pre-push check](#pre-push-check)) instead of the full type check and tests. Use it where the full check takes too long for the free minutes; the full check then runs locally before deploying.

Go, with releases on `v*` tags:

```yaml
# in .github/workflows/ci.yaml, next to the ci job
  go:
    uses: ryusenkei-inc/toolkit/.github/workflows/reusable-go.yaml@main
```

```yaml
# .github/workflows/release.yaml
name: Release
on:
  push:
    tags: ['v*']
permissions:
  contents: write
jobs:
  release:
    uses: ryusenkei-inc/toolkit/.github/workflows/reusable-go-release.yaml@main
    with:
      checks: test "v$(node -p "require('./package.json').version")" = "$GITHUB_REF_NAME"
```

```yaml
# .github/workflows/pr-title.yaml
name: PR title
on:
  pull_request:
    branches: [main]
    types: [edited]
concurrency:
  group: pr-title-${{ github.ref }}
  cancel-in-progress: true
permissions:
  contents: read
jobs:
  title:
    uses: ryusenkei-inc/toolkit/.github/workflows/reusable-pr-title.yaml@main
```

| Workflow | Steps |
| --- | --- |
| `reusable-ci.yaml` | Checkout (full history), mise, pnpm, `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm run --if-present test`, the `checks` input, the PR title (Conventional Commits form only, not for Dependabot), and a gitleaks scan with `.gitleaks.toml` |
| `reusable-pr-title.yaml` | Re-checks the PR title form (Conventional Commits) when it is edited, with no checkout and no install |
| `reusable-go.yaml` | `go vet` and `go test` on each OS in `os` (Ubuntu, macOS, Windows by default), then `go build` for each `GOOS/GOARCH` in `targets` on Ubuntu. The Go version comes from `go.mod` |
| `reusable-go-release.yaml` | For a `v*` tag: `go test`, the `checks` input, then GoReleaser with the caller's `.goreleaser.yaml`. The caller grants `contents: write` |

- `terraform`: space-separated directories to check with `terraform fmt -check` and `validate` (no backend, so no credentials). Terraform comes from the caller's `mise.toml`.
- Go uses `reusable-go.yaml` as a second job next to `ci`; on a private repository, set `os: '["ubuntu-latest"]'`, since macOS and Windows minutes count several times. Rust jobs stay in the calling workflow.
- npm license checks: add `pnpm exec ryusenkei-licenses` from `@ryusenkei/scripts` to `checks` (see its README).
- PR title edits run in their own workflow. In the same workflow, the later `edited` run would overwrite the `ci` job's result with "skipped" and hide a failure.
- `@main` follows toolkit's `main`, so fixes reach every repository at once. A breaking change gets a new file name instead of changing these.

## Versioning

- major: a check is removed or changes incompatibly
- minor: a check or an option is added. While the major version is 0, a breaking change is a minor too
- patch: fixes and wording

See the [CHANGELOG](CHANGELOG.md) for what each version changed.
