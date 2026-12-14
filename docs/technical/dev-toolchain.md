# Faster local development for Labre MCP

Measured on 2026-12-14 against `origin/staging` at `4efdecd`. The [performance opportunity](https://app.notion.com/p/4304341bfd4680d6a236d897f4cd6160) targets the Vite 8 and Oxc toolchain. [BlockSuite #870](https://github.com/formicoidea/blocksuite-labre/pull/870) provided the version pairing and formatter precautions. This package serves MCP over HTTP and stdio and exposes two NodeNext entry points.

## Toolchain and decisions

| Component | Before | After |
| --- | --- | --- |
| Development Node | CI 22, local 24.14.1 | 24 LTS from `.node-version`, local measurements on 24.14.1 |
| pnpm | 10.21.0 | 10.34.10 |
| TypeScript | 6.0.2 | 7.0.2 native |
| Node declarations | 25.6.0 | 24.19.5 |
| Source execution | tsx 4.21.0, esbuild 0.27.7 | Vite+ 1.10.0, Oxc via `vite-plus/register` |
| Vite / Rolldown | absent | 8.4.2 / 1.4.0 inside Vite+ |
| Tests | Node test runner on src | Node process isolation plus Vitest 5.1.2 for scripts |
| Format / lint | no formatter, linter, hooks or staged-file setup in the repository | Oxfmt 0.82.0 and Oxlint 1.97.0 |
| Actions | checkout, pnpm/action-setup and setup-node v4 | v7, v6 and v7 respectively |

The published Node floor stays at 20. Production dependency ranges, public export paths, the CLI, runtime configuration, recipes and schemas are unchanged. `@resvg/resvg-js` and `@types/lodash.merge` stay in place. The only direct development dependency removed was tsx. The Vite core overrides keep both optional tsx and esbuild peers out of the installation. No Prettier, ESLint, Playwright, Babel or SWC setup needed migration. Playwright 1.66.0 would add a browser dependency to a server-only test suite.

- This is one package. The new [pnpm workspace settings](https://pnpm.io/10.x/settings) preserve the existing Copilot security override and pin the Vite+ core alias. There was no workspace file, catalog, task orchestrator or project reference graph. Keep the existing lockfile format and use the latest 10.x patch. The registry also offered pnpm 12.29.0. Its [major migration](https://pnpm.io/migration) changes configuration and installation policy, with no measured advantage here.
- The [Vite+ migration rules](https://viteplus.dev/guide/migrate-rules) pair 1.10.0 with `@voidzero-dev/vite-plus-core@8.4.2000`. The installed CLI reports Vite 8.4.2. Standalone Vite 8.4.3 would introduce another engine. Vitest uses this Vite stack and its native Rolldown integration. No [Rollup options](https://vite.dev/guide/migration), client prebundling, HMR, SSR app, web workers or Vite plugins existed. The daemon still runs directly on Node. The filesystem strategy loader, package imports, relative asset URLs and declaration maps require a module tree. Keep `tsc` for production. The Vite web commands `vp dev`, `vp build` and `vp preview` are inappropriate for this target.
- [TypeScript 7](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) supplies native `tsc` directly. Both strict projects use explicit Node types. Each no-emit check has its own incremental state in `node_modules/.cache`. The scripts project also checks the Vite+ config. Running the second compiler directly removes a nested package-manager launch. Full emit deliberately regenerates every output, even after deleting dist. No local analyzer imports the legacy compiler API. No TypeScript 6 alias is needed. Vite+ ships tsrs 7.1.0-rc.1 for its own analysis. It never replaces either stable compiler invocation.
- The original test glob covers 129 files, including 16 standalone assertion programs, some with explicit exits. Keep the Node runner and its default isolated worker pool. Replacing the loader removes repeated tsx/esbuild work without sharing mutable module state across files. The dataset suite under scripts was outside that glob. Its 21 tests now run in [Vitest 5](https://vitest.dev/guide/migration/). No earlier Vitest mocks, browser settings or project roots existed. Keep default isolation and mock clearing. Vite's Node resolver needs the `labre-mcp-dev` condition to resolve `#schemas` and friends on a clean checkout before any build.
- Oxfmt uses single quotes, two spaces, a 100-column width, LF for owned modules and no embedded-language formatting or import/package sorting. The formatter excludes reference data, snapshots, Markdown prompts, static HTML and vendor files. No runtime templates were rewritten internally. The mechanical commit was checked by comparing parsed TypeScript trees for all 319 changed files, ignoring grouping parentheses and equivalent quoted property names.
- Oxlint enforces correctness errors with TypeScript and Oxc plugins. It found an unsafe optional chain in an assertion, now guarded explicitly. Unused bindings had no previous gate. Report them and cap them at the observed 63 with `pnpm lint`. Lower the cap as the backlog shrinks. The exploratory type-aware pass reported 2,151 findings, including 2,034 floating promises, many from Node test declarations. Triage those separately before adopting type-aware rules. The two strict compiler checks remain mandatory.
- The [VS Code extension pack](https://viteplus.dev/guide/ide-integration) supplies Oxc and Vitest. Use a TypeScript 7 capable language service. No legacy SDK path is forced. The editor itself was not opened.
- CI keeps the `CI` workflow, `test` job, pull request trigger and pushes to staging/master. The staging API reported no required status contexts and a pull-request ruleset. CI uses read-only repository access, the pnpm store cache, a frozen install, the same local gate and a schema drift check. [Vite+ scripts](https://viteplus.dev/guide/run) run uncached by default. Keep the local compiler caches and avoid caching tests, local profiles, dist or authenticated tasks. The package has no independent workspace builds to schedule. Tests and the compiler already parallelize internally.

## Daily use

Run from the package root. Use the example profile and leave provider keys unset for tests. The local gate copies the example only when the user profile is missing.

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm mcp:stdio
pnpm format
pnpm format:check
pnpm lint
pnpm check
pnpm typecheck
pnpm build
pnpm mcp:prod
pnpm mcp:stdio:prod
node --import vite-plus/register --conditions labre-mcp-dev --test "src/core/**/*.test.mts"
pnpm test:scripts
pnpm test
pnpm schemas
pnpm ci:local:fast
pnpm ci:local
```

`pnpm check` is the interactive `vp check` for formatting and lint. The local gate also enforces the warning cap, both type checks, production emit and both test suites. Use `pnpm exec vp run build` or `pnpm exec vp run dev` for the package scripts. `pnpm exec vp test run` covers only scripts. Use `pnpm test` for the complete suite.

## Measurements

Windows x64, Intel Core Ultra 7 258V, 8 logical CPUs, Node 24.14.1 in two worktrees. Wall-clock seconds include the package manager except for direct HTTP probes. Medians use three successful samples. Reduction is (before − after) / before. Speedup is before / after.

| Operation | Before (s) | After (s) | Reduction | Speedup |
| --- | ---: | ---: | ---: | ---: |
| Frozen install, existing modules and warm store | 7.847 | 7.211 | 8.1% | 1.09× |
| Both type checks, unchanged files | 25.591 | 3.548 | 86.1% | 7.21× |
| Full production emit with maps and declarations | 18.157 | 18.850 | −3.8% | 0.96× |
| Complete tests including integration | 165.887 | 96.704 | 41.7% | 1.72× |
| New HTTP process to healthy response, warm | 8.670 | 7.113 | 18.0% | 1.22× |
| New lint gate | — | 4.733 | — | — |
| New format check | — | 5.099 | — | — |

The machine was busy with other work. Durations varied considerably. An initial run with overlapping processes gave 31.610 → 20.172 s for type checks, 23.271 → 26.942 s for full emit and 22.150 → 9.005 s for warm HTTP. We repeated those operations sequentially. For build and typecheck, run old/new, new/old, old/new. The table uses those paired medians. Original full builds took 18.157, 18.564 and 12.620 s, native builds 25.200, 18.850 and 8.581 s. The small median slowdown falls within that spread. Neither a full-build speedup nor a precise causal attribution is established. Type checks include reuse of incremental state and elimination of the nested npm command, so the ratio does not isolate compiler speed. Test samples were 190.215, 165.887, 154.585 s and 98.556, 85.299, 96.704 s. Both groups experienced concurrent work. The original 1,675 tests still pass and the new command runs 21 more.

The build emits 275 JavaScript modules in both trees. Their aggregate size rose from 1,306,623 to 1,321,704 bytes (+1.2%, including comments and formatting). No app bundle exists. The startup script launches a new loopback process for each sample and checks a real HTTP response. First observed launches took 9.547 and 5.778 s. The initial launch is not a controlled cold-cache measurement. No OS cache was flushed. No hosted CI duration, memory peak, HMR or browser rendering time was inferred.

## Reproduce

From each checkout run the same scripts using Node 24. For the unmodified checkout, substitute the absolute paths to these two scripts in the migrated checkout and keep the original working directory. Install the pinned packages first and prepare the sample profile. Use the same host, no provider keys, and an unused local port 17687. Run each group separately on an idle machine.

```sh
node scripts/bench.mts install typecheck build
node scripts/bench.mts test
node scripts/bench.mts format lint
node scripts/bench-startup.mts
```

The first script runs each supported command three times and stops on failure. For stricter comparisons, alternate individual `pnpm build` and `pnpm typecheck` invocations between checkouts as described above. Keep the warm store and record machine load. Avoid timing a full install against an already populated directory. The old checkout has no lint or format command.

## Validation and remaining work

- Frozen installs, format check, lint, both compiler projects, full emit, Node tests and Vitest passed locally. No Node skips, cancellations or failures. The generated schema check is part of the local delivery procedure.
- A strict client imported the public functions, schema values and types with both TypeScript 6.0.2 and 7.0.2 using NodeNext resolution against dist. The two JavaScript exports loaded in Node. The production stdio process echoed a JSON-RPC ping. In a browser the HTTP process returned healthy, version 0.3.0, seven tools and the expected non-degraded ping. Live billing providers and external consumer applications were not exercised.
- The Copilot SDK chain still includes `os-theme@0.0.8` with a TypeScript 5 peer range, already incompatible with the earlier TypeScript 6. Its Node export is compiled JavaScript. No peer suppression or production upgrade was added. Check upstream before updating Copilot. Keep the lockfile security pin.
- Next measurements should isolate build I/O on an idle Windows runner and Linux CI. Review unused imports for side effects before removal. Try type-aware rules first on application modules without Node test declarations. Measure peak memory and worker concurrency before changing the default pool.

## Porting to another repository

1. Read the local delivery rules and inspect consumers, runtime engines, generated files, test globs and protected workflow names. Keep a clean reference worktree and time the original commands.
2. Check the registry and the framework's supported Vite matrix. Pin one package manager and one Vite+ core. Preserve security overrides and production contracts. Use a catalog only when multiple packages share versions.
3. Validate native `tsc --version`, each strict project and a consumer of emitted declarations. Add the official JS API compatibility package only when an actual tool needs it.
4. Switch one loader or test group at a time. Verify package conditions on a clean tree, isolated state, test counts, mocks, asset paths and real transport behavior.
5. Protect fixtures, generated and vendored material before formatting. Review parsed differences and keep mechanical edits in a separate commit. Introduce actionable lint errors and record any backlog.
6. Re-run frozen installs and identical measurements. Report regressions and noise. Preserve required job names and PR triggers, run the local delivery process, and wait for publication approval.
