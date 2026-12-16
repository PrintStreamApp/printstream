# Development

How to work on PrintStream itself. For simply running PrintStream, see the [README](../README.md) quick start and [docs/deployment.md](deployment.md).

## Stack

- **Backend:** Node.js + Express + Prisma (PostgreSQL) + MQTT + WebSockets
- **Frontend:** Vite + React + Joy UI + TanStack Query, installable as a PWA
- **Shared:** TypeScript Zod contracts and compatibility helpers in `packages/shared`
- **Plugins:** First-class plugin system on both the API and the web client (see `ARCHITECTURE.md`)

## Repo layout

```
apps/
  api/        Express + MQTT + WS + Prisma + plugin host
  web/        Vite + React + Joy UI PWA + plugin host
  bridge/     Printer-LAN runtime (discovery, MQTT/FTPS/camera, library storage)
  slicer/     Standalone slicer worker container
packages/
  shared/         Zod contracts shared between api, bridge, and web
  bridge-runtime/ Shared LAN transport (MQTT/FTPS/camera/SSDP) used by api + bridge
  sea-runtime/    Generic single-file-executable (SEA) plumbing (service install, tray, paths)
.github/      CI workflows
docker/dev/   Development process image
```

## Quick start

The editor and printer bridge stay on the host. Docker runs the remaining Node watchers, PostgreSQL, and optional slicer from this checkout, with the source tree mounted at `/workspace`. The bridge is the deliberate exception because Docker Desktop's Linux network cannot reach every printer LAN that WSL can. Each worktree receives a separate Compose project, database volume, and loopback web/API ports; only Traefik is machine-wide.

```bash
cp .env.server.example .env
nvm install
nvm use
npm ci                 # initial clone only; this installs Devkit itself
npm run dev:bootstrap   # once per machine
npm run dev
```

The host uses the exact Node/npm pair in `.nvmrc` and `package.json` for the thin launcher (currently Node 22.23.4 and npm 10.9.9). Do not run the install with Node 24/npm 11: the engine check rejects that pair. The image supplies the matching Node 22 runtime, PostgreSQL tooling, and the slicer toolchain. The host bridge uses `ffmpeg` from `PATH` (or `BRIDGE_FFMPEG_PATH`) for camera relay; printer status, library storage, and printing still work when it is absent, but camera streaming does not. `npm run dev:down` removes this checkout's containers and network while preserving its database volume. Run `npm run dev:host -- snapshot` when the primary checkout's current data should become the baseline for new worktrees.

If the pinned host runtime is unavailable, install through the pinned container while preserving host ownership:

```bash
docker run --rm --user "$(id -u):$(id -g)" --volume "$PWD:/workspace" --workdir /workspace node:22.23.4-bookworm npm ci
```

The root `package.json` lists which dependencies may run their install scripts in `allowScripts`. Approved: Prisma's client, engines and CLI, esbuild, the embedded PostgreSQL binaries, and Devkit (a git dependency, approved unpinned). Denied: fsevents (it ships a prebuilt binary). The pinned npm 10 ignores the field and runs every install script; npm 11 honours it and skips any unlisted script with a warning, so the list takes effect with the move to npm 11. The keys name exact versions, so a bump of an approved package updates its key in the same commit.

## Validation

Run `npm run validate` on the host after `nvm use`. The command uses Devkit to start and provision the worktree's PostgreSQL infrastructure when no configured database is already reachable, so the database-backed migration tests never silently skip just because `npm run dev` is stopped. Docker Desktop must therefore be available unless `TEST_ADMIN_DATABASE_URL` or `DATABASE_URL` names a reachable PostgreSQL cluster on which the tests may create and drop temporary databases. It also regenerates the install-local Prisma client before typechecking, so `npm ci` followed by validation is sufficient in a fresh worktree.

Validation deliberately stays outside the development container: the source-mounted container sees the checkout's host-installed `node_modules`, while the validation lock and content-addressed test cache live in the host's cache directory and are shared across worktrees. Moving the command into the development container would add a Docker dependency without providing a clean dependency install, and would lose the fast shared-cache path the validation scripts are designed around.

The development image, host validation, and CI all select the same exact Node version. CI remains the clean-environment check: it starts from a fresh checkout, runs `npm ci`, provisions PostgreSQL 16, then runs the production build and full validation suite. The suite runs as parallel jobs: one runs everything except the TypeScript tests (`npm run validate -- validate:checks`), and three each run a round-robin third of the tests (`NODE_TEST_SHARD=2/3 npm run validate -- test`, or `npm test -- --shard=2/3` without the database preparation). Every publishing workflow calls the same jobs as its gate, so it validates each commit once: each job queues per commit, and a later gate for a commit that already passed that job reuses the result instead of running again (`scripts/ci/find-passed-gate.mjs`). Pull requests always run in full. Use the development container for the running application and its heavier system dependencies, not as the default validation shell.

`npm run dev` generates the install-local Prisma client, waits for the local database, and applies checked-in Prisma migrations before it starts the API and web watchers. If the database cannot consume the checked-in migration history as-is yet, startup falls back to `db push` and baselines the current checked-in migrations so future deploys can return to normal `migrate deploy` behavior.

That fallback is a compatibility bridge, not a substitute for real migrations. If a feature needs a new table or column, add and commit a real Prisma migration before considering the change complete.

For local schema work, prefer `npm run db:migrate -- <name>` so Prisma records a real migration in `apps/api/prisma/migrations/`.

To clear local auth identities, roles, sessions, service accounts, and auth-provider setup state while preserving workspaces, printers, library files, jobs, and other app data, run `npm run db:reset-auth`. The script reseeds built-in platform roles and each existing workspace's built-in roles after the reset.

## Multi-checkout development

Running several checkouts at once (a few Git worktrees, or two projects that both want port 5173) normally means renumbering ports by hand. Devkit removes that: each checkout gets its own hostname, database, and ports, all derived from its path.

```bash
npm run dev:bootstrap    # once per machine
npm run dev:host -- snapshot     # once, from your primary checkout: capture current dev data as the baseline
nvm use                  # use the exact Node/npm pair declared by this repository
npm run dev:prepare-worktree     # once in a new linked worktree
npm run dev              # in any checkout or worktree
```

Each worktree must contain a real `node_modules` directory. Do not symlink it from the primary checkout or a sibling: the development container mounts only the current worktree at `/workspace`, so an external symlink is invisible there. `npm run dev:prepare-worktree` first delegates to the machine-level `devkit prepare` command, which copies declared ignored files and replaces a missing, stale, or linked dependency tree transactionally. It deliberately stops there: creating or opening a worktree does not start Docker, provision PostgreSQL, register a proxy route, or restore runtime data. A fresh standalone clone still needs one explicit `npm ci` to install Devkit itself. The generated Prisma client is also install-local, so startup regenerates it inside the container before touching the database and full validation regenerates it before typechecking.

Worktree preparation derives no runtime resources. On the first `npm run dev`, Devkit derives the checkout's hostname, ports, Compose project, and isolated database, restores the database and paired filesystem baseline, and registers its proxy route. The ignored `.env` is copied during preparation; if the worktree already has one, Devkit leaves it alone. Use `npm run dev:remove-worktree` to remove a feature checkout; it tears down the checkout, removes the worktree, and deletes its private database, slicer-data, and slicer-work volumes while preserving the shared slicer-engine cache. `npm run dev:host -- prune` remains available for database volumes orphaned by worktrees removed outside this workflow. `npm run dev:cleanup` removes a linked worktree's private containers, network, database, and slicer volumes but leaves the worktree itself; Devkit's README (https://github.com/Dynamic-Solutions-Canada/devkit#readme) covers cleanup, runtime selection, and remote development.

Only one dev stack may run for a checkout. A second `npm run dev` exits before starting watchers and names the active host launcher/bridge or occupied web/API ports. Admission occurs before Devkit preflight, so a rejected duplicate does not replace the existing proxy route or reinstall the running checkout's dependencies. In host mode those ports are part of the proxy identity, so Vite also refuses a collision instead of silently moving to a URL the checkout hostname does not serve.

If the host launcher was killed while its checkout containers survived, use:

```bash
npm run dev -- --resume
```

The generic hardware-free target in `compose.klipper-emulator.yml` uses its own explicit project, `printstream-klipper-emulator`. Keep it separate from the app's Compose project: safe resume deliberately refuses unexpected services in the app project. If an older invocation created `printstream-klipper-1`, inspect and retain its `/printer/printer_data` volume before moving only that emulator container. An external-volume override can reuse the verified old volume; do not delete it or use `--remove-orphans` against the app project.

Resume verifies the observed Compose project, exact configuration files, checkout source mount, node command, loopback web/API port bindings, and healthy database. A configured remote slicer must already be running in that same project. Foreign services, overridden Compose definitions, duplicate host launchers, and independently running host bridges are refused before any proxy write. Stop an existing host bridge deliberately before resuming; resume never kills or adopts it.

Resume attaches to node logs, starts the existing host bridge supervisor against the same API port, and registers this new launcher's proxy lease. It does not run dependency installation, migrations, compiler builds, engine setup, or Compose recreation, so the surviving volumes, bridge state and installed slicer remain untouched. Existing source-staleness health checks still apply: resume is reconnection, not a freshness repair. Ctrl-C stops only this attachment's bridge and removes its route, preserving the containers. `npm run dev:down` remains the explicit complete teardown path. Resume requires Linux host process inspection (including WSL); it fails closed when that inspection or Docker ownership cannot be established. Normal startup remains appropriate for a stopped stack. Stopping the adopted node container also ends its log follower and this attachment, removing the proxy route. After a deliberate node restart, reattach with `--resume`; the removed route otherwise returns the proxy's plain `404 page not found` to all background requests. Before a schema/client upgrade, stop application writers and back up the database named by the application's `DATABASE_URL`, which may differ from the container's initial `POSTGRES_DB`. The host launcher lease is outside `node_modules`, under Devkit's `printstream-runners` directory. Dead runner leases are reclaimed, but the brief admission guard is never stolen automatically. If a launcher dies during that guard, the error names its file: inspect its recorded PID and remove the abandoned guard only after establishing that the owning process exited.

The container API and host bridge each run under the same polling supervisor rather than `tsx watch`. If WSL or the container runtime kills a service child under memory pressure, the supervisor logs the exit and restarts it with bounded backoff; edits to service source or compiled shared dependencies also trigger a reload. Unchanged compiler rewrites, type declarations and test outputs do not reload services; runtime additions, deletions and content changes do. This keeps the proxy from remaining alive with a permanently missing API or bridge behind it, without disconnecting printers for a no-op rebuild. Supervisor changes take effect on the next normal dev launch.

## Slicer sidecar in development

By default the slicer runs in the same place as the rest of the dev stack: `npm run dev` starts it on port `4010` alongside the API and web watchers (see the architecture note further down for the x86 and arm64 paths). A host without the native toolchain can opt into the Compose sidecar described below. The slicer image downloads the latest stable BambuStudio AppImage from `bambulab/BambuStudio` during Docker build unless you provide an explicit override. During the image build, PrintStream also generates BambuStudio's `machine_full`, `process_full`, and `filament_full` preset caches from the bundled profile JSONs so CLI slicing has the same default preset data normally prepared during UI setup. The default CLI argument template is `--slice {plate} --debug 2 --outputdir {outputDir} --min-save --export-3mf {outputFileName} {input}`.

Use `BAMBUSTUDIO_APPIMAGE_URL` only when you want to pin a specific AppImage URL instead of using GitHub's latest stable release. Use `BAMBUSTUDIO_APPIMAGE_ASSET_REGEX` if the upstream release contains multiple AppImage assets and you need to force a particular filename pattern.

`SLICER_SERVICE_URL` comes from your local env file, and `npm run dev` points it at the slicer it started for you. Override it only to use a remote worker instead. To verify the local slicer once `npm run dev` is up, ask through the checkout API health endpoint; the slicer's internal `4010` port is intentionally not published:

```bash
curl http://issue-123.printstream.localhost/api/health
```

Then upload an unsliced `.3mf` project to the library, and use the file action menu's `Slice` command. The slicer runs BambuStudio under isolated `HOME` and XDG config/cache directories inside the slicer work volume so first-run state does not use the container user's default home. The exact `SLICER_CLI_ARGS_TEMPLATE` must match the CLI flags supported by the BambuStudio build you install; PrintStream substitutes `{input}`, `{output}`, `{outputDir}`, `{outputFileName}`, 1-based `{plate}`, `{plateZeroBased}`, `{homeDir}`, `{configDir}`, `{cacheDir}`, and `{dataDir}`.

On **x86** the slicer runs alongside the other watchers automatically as part of `npm run dev` (it bootstraps BambuStudio into a named volume on first run; see the slicer development notes). On **arm64** (BambuStudio is x86-only) `npm run dev` instead bootstraps an x86-64 **qemu-user emulation** environment and runs the same slicer locally under emulation: slower than native but real, local slicing with no remote dependency (first run downloads ~400MB once; see the slicer development notes). Set `PRINTSTREAM_DEV_SLICER=remote` in `.env` to skip the in-process slicer and point `SLICER_SERVICE_URL` at a reachable slicer instead.

### Running the slicer as a container instead (host machines)

The development process image includes BambuStudio's runtime libraries and, on arm64, `qemu-user-static`, the x86-64 cross toolchain (`gcc-x86-64-linux-gnu`, `libc6-dev-amd64-cross`), and `weston`.

The slicer image already carries the lot, including the arm64 emulation sysroot, so a host machine can run the same engine without installing any of it:

```bash
docker compose -f compose.dev.yml --profile slicer up -d slicer
```

Set `PRINTSTREAM_DEV_SLICER=remote` in `.env` (`run-dev.mjs` reads `.env`, so it does not need to be a shell prefix). `npm run dev` then starts the checkout's Compose slicer automatically and points the API at `http://slicer:4010` on that checkout's isolated network. The fixed internal port can be reused by every worktree because it is never bound directly to the host.

**It builds from THIS checkout**, so the container runs the code you are editing, and the engine downloads once into a machine-wide named volume. Every active worktree has its own lightweight slicer container and work volume, but the image tag is derived from the baked slicer inputs: worktrees with identical inputs reuse one completed image, while a branch that changes the slicer, its shared code, or its build dependencies receives a separate image. Docker shares the large runtime layers between those images. Measured on an arm64 host: about 1m40s for a full build, 14s to rebuild after a slicer source change, 4s when nothing changed.

`npm run dev` rebuilds the container when your slicer source is newer than its image. The build is layer-cached, and after a successful rebuild dirty source is recognised as current rather than rebuilt again on every start. `dev:doctor` reports the same state without changing it and names the manual command:

```bash
docker compose -f compose.dev.yml --profile slicer up -d --build slicer
```

To skip building entirely when you are not touching the slicer, point `SLICER_IMAGE` at the published engine and pull it instead.

The default CLI template includes `--export-json` so the slicer generates metadata (estimated print time, filament weight, filament cost) which the web UI displays in the slicing progress toast and final result. The metadata comes from the JSON export file generated during slicing.

BambuStudio CLI logs all diagnostics through stdout/stderr, and some successful slices include upstream `warning` or `error` lines such as missing system preset JSON files or invalid tool-change commands found while analyzing generated G-code. Treat the PrintStream job status and the presence of a saved `.gcode.3mf` artifact as authoritative; the slicer only fails the job when the CLI exits non-zero or no output artifact is produced.

## Testing

```bash
npm run test
```

This runs the repo's TypeScript test suite via Node's built-in test runner. `npm run validate` includes linting, typechecking, tests, and Prisma schema validation (the tests run last, after everything else in `validate:checks`), so new features should add or update focused regression tests before they are considered complete. Typechecking runs before tests because it builds the workspace packages that tests import through their `dist` entry points; this keeps validation reliable after a clean `npm ci`. Validate runs its stages at the lowest CPU scheduling priority (`scripts/dev/run-low-priority.mjs`), so it can share a machine with the running dev servers without starving them; it only takes longer when something else actually wants the CPU.

### Validate is incremental

`npm run validate` skips test files it has already proved green. Each file is keyed on a digest of its own bytes plus its whole first-party import graph, plus the things no graph contains (the lockfile, the tsconfigs, the runner itself, and the environment the runner keys off). Change one file and only the tests whose graph reaches it re-run; change nothing and no test runs at all. The typecheck stage is incremental too, so an unchanged program replays its diagnostics from the buildinfo instead of re-checking.

The cache lives outside the tree, under `${XDG_CACHE_HOME:-~/.cache}/printstream-validate/<clone>/`, keyed on the git *common* dir. That means **every worktree of a clone shares it**: a worktree that only touched `apps/web` inherits the api, shared, bridge and slicer results the main checkout already proved. The digest records whether a database is configured, not its address, so worktrees whose Devkit databases listen on different ports still share results; a run without a database never reuses results proved with one.

Three rules worth knowing, because they are what makes the cache safe to trust:

- **Only a fully green run records anything.** A failed run teaches the cache nothing, deliberately: attributing per-file results from a failure would mean trusting output parsing to have spotted every failure, and a file wrongly recorded as green would vanish from the suite until its bytes changed.
- **A file whose digest cannot cover everything it depends on is never cached.** That is any test with an unresolvable dynamic import, and any test that reads the repo from disk (the `apps/web/src` convention guards, the fixture readers). About 60 of the 760 files run every time. Add `@validate-cache-never` in a comment to opt a test out by hand.
- **Skipping is always printed.** A cached run says how many files it skipped; it must never read like a full run.

Controls: `npm run test -- --no-cache` (or `PRINTSTREAM_NO_TEST_CACHE=1`) ignores it for one run, `npm run test -- --clear-cache` empties it. Deleting the cache directory is always safe and costs one slow run.

Measured on a 12-core development container, test stage only (add roughly 9s for lint, script tests, typecheck and prisma validate):

| Working tree | Test files run | Test stage |
| --- | --- | --- |
| Cold cache | 760 | 95s |
| Unchanged since a green run | 61 | 8s |
| One `apps/api/src/lib` file changed | 88 | 13s |
| One `apps/web/src/lib` file changed | 71 | 17s |
| One `packages/shared/src` file changed | 430 | 82s |

The last row is the cache working correctly rather than failing: 430 test files genuinely reach that module. The 61-file floor is the always-run set described above.

### Validate serialises across worktrees

Concurrent full validates do not finish sooner in aggregate: the CPU is already saturated by one run, because each `node --test` child uses about two cores. Running three at once instead made each take 375s rather than 110s and produced load-induced flakes that never occur solo. So `npm run validate` takes a repo-wide lock (`scripts/dev/run-exclusive.mjs`) and queues behind any other validate on the same clone, reporting who it is waiting for. `PRINTSTREAM_NO_REPO_LOCK=1` runs anyway.

`npm run validate:changed` also takes the lock because its whole-program typecheck can compete for the same memory. Both commands acquire the lock before preparation (including any Devkit dependency refresh and PostgreSQL setup), and hold it until their children finish. Lock acquisition errors fail the command instead of silently running concurrently. Script tests run at most two files concurrently; all files still run. Linux PID namespaces are recorded so a sandbox cannot mistake a host process for a dead holder. Cancellation terminates the owned POSIX process group before releasing the lock.

A controlled Linux ARM64 script-test comparison (120 passing tests, process-tree RSS sampled every 100 ms) reduced the peak from 528 MiB at Node's default concurrency to 301 MiB at two files, with runtime changing from 4.42s to 4.62s. These are script-stage figures, not a whole-validation or host-memory claim. A separate 893-file import-graph comparison retained about 2 GiB in esbuild after planning before service cleanup, versus zero afterward; planning took 2.65s and 2.47s respectively. Cleanup reduces overlap with test workers, not the peak during graph construction itself.

Direct `npm test`, `npm run typecheck`, `devkit prepare`, and unrelated repositories do not acquire this lock; use `node scripts/dev/run-exclusive.mjs <command> ...` to coordinate a standalone heavy command.

### The inner loop

`npm run validate:changed` is the fastest feedback path: it lints only the changed files, typechecks in full (TypeScript is whole-program, so this is what catches a changed shared module breaking a consumer elsewhere), and runs tests scoped to each changed file's subtree. It prints the scopes it chose and names what it could not cover. It is a subset by construction, not a gate: behavioural breakage in a consumer outside those subtrees is not covered. Use it while iterating; use `npm run validate` before you commit.

The cache planner stops its esbuild service after import-graph calculation so its native heap does not remain resident alongside test workers. The aggregate test runner runs the whole suite in sequential batches of 50 files, and Node isolates each file in its own subprocess. The batch boundary releases the aggregate process's native memory and test metadata instead of retaining them across the entire suite; failures are still collected across every batch before reporting. An unattributed failed batch is re-run file-by-file so aggregate pressure cannot hide the responsible test. Within a batch, concurrency is capped so a busy/shared CPU does not make timing-sensitive suites flake. The default is the lowest of half the available cores, four workers, and a memory budget that reserves 3 GiB for dev servers and the host before allowing about 1.5 GiB per worker. This matters in WSL and memory-capped containers, where CPU-only sizing can otherwise fill swap. Tune concurrency explicitly with `npm run test -- --concurrency=<n>` or `NODE_TEST_CONCURRENCY=<n> npm run test` when a dedicated machine can sustain more. The batch size can be overridden with `--batch-size=<n>` or `NODE_TEST_BATCH_SIZE=<n>` for diagnostics. Pass a path substring to scope the run, e.g. `npm run test -- print-job-recorder`.

When a run fails, the runner re-runs only the failing files one at a time to pinpoint them and to separate genuine failures from load-induced flakes (a file that fails under the full run but passes alone). It exits non-zero only for reproducible failures.

The aggregate test runner uses Node's compact `dot` reporter by default to keep successful runs readable. Use `npm run test -- --reporter=spec` when you need per-test names while debugging a failure.

## Maintainer utilities

The Home Assistant integration's Python is checked by `npm run check:ha-python` (part of validate): ruff lint and format checks plus its `unittest` suite, run in a small Python 3.12 image (the oldest Python the minimum Home Assistant, 2024.11, allows) built from `integrations/home-assistant/tooling.Dockerfile`, so the host needs Docker but no Python packages.

App icons come from the masters in `assets/brand/` (`icon.svg`, `icon-maskable.svg`): run `npm run icons` after changing one, and `npm run check:icons` (part of validate) fails when a committed icon no longer matches. `assets/brand/README.md` explains which outputs devkit-icons writes and the two that are generated here instead.
