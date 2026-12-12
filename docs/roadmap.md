# Roadmap

This is the single plan for this repository: all current and future work, and the handoff for resuming it. Campaigns are sections below, and their items interleave in **Sequence**. "Resume the roadmap" means continue from **Status**.

The existing [TODO.md](../TODO.md) remains the deferred ticket queue; this campaign does not supersede its unrelated work.

## Status

- Integrated foundation: R1 [shared registry](https://github.com/joshuarli/extensions/commit/f91576113d1b630d0529c6c9a9e79e3fe1cdaea7)
  creates and reopens portable packets; R2 binds the CLI and official stdio MCP
  transports to it. R3 offline Onefile intake has a pinned Defuddle fixture
  replay and [bounded archive inspection](https://github.com/joshuarli/extensions/commit/40f155e703ba2be3567bc71bf5ae5c2d377c1ddc).
  R4 [source derivatives and FTS5](https://github.com/joshuarli/extensions/commit/713bc69ed3e578c8914907c6524cd958afd81283)
  revalidate canonical coverage; R5 provides bounded host-result import and an
  injectable search adapter.
- R6 offline assembly uses both transports for acquisition, claims and
  verification. [Guarded packet views](https://github.com/joshuarli/extensions/commit/2a3374a3a99b97fc0e5533e5e0fdad8df8f0a453)
  and the [host-agent guide](https://github.com/joshuarli/extensions/commit/e662482d61de209212373dd2fe4a73194edd7c20)
  are integrated. [Public source-asserted dates and mirror grouping](https://github.com/joshuarli/extensions/commit/83516ba428302bf187fe526f133cd4ec858df5dc)
  preserve unreviewed semantics and unknown copy coverage. Dated queries report
  excluded undated matches; generated views protect edits. Offline execution
  requires independently approved role-specific executable pins; pins do not
  establish process isolation.
- The [R7 synthetic offline evaluator](https://github.com/joshuarli/extensions/commit/03279e01d52dd08508aa198e1e76a6a55bc70356)
  independently qualified on this stack: both transports reopened moved packet
  bytes and locators, and resume acquired only changed or new fixture evidence.
  Two distinct producers of one raw revision preserved both locators. This is
  not the live bzip pilot, which remains blocked on qualified capture and
  research egress.
- On candidate `da7ebe77d88778f5ce440e3bed8bc22d502689cf`, the author reports
  the normal `pnpm run check` passed 875 tests, skipped two Chromium tests and
  failed none. The seed fixture fix and parity tests both passed independent
  focused review. The earlier independent offline Fenpack replay and
  local owned-tool provenance/no-network observation passed. Offline checks are
  green on this candidate only; full R8 and live campaign acceptance remain open.
- The reviewed baseline uses Node `24.22.3` and frozen pnpm `11.0.2`. A clean
  R0 run passed 302 tests with two skips and one inherited Instagram timeout;
  a narrower run reproduced a base64 subprocess timeout on the untouched
  baseline. Neither timeout was waived or represented as a passing full suite.
- **Owned Node (qualified 2026-12-12, [#32](https://github.com/joshuarli/extensions/pull/32)):**
  both `check` jobs (`ubuntu-26.04`, `ubuntu-26.04-arm`) install node-build
  `release-0d7ecf8ade21af425f7a2c76b8edf74433f75d33` Node `26.14.0` through
  buildlib setup and `.github/tools.lock.json`, and run frozen pnpm `11.0.2`,
  `pnpm run check` and `pnpm run lint` in a pinned Alpine userspace, because the
  musl Node cannot select native bindings on a glibc host. Run 48910430505
  passed on x64 and arm64: 126 files, 874 tests passed, 3 skipped, and Oxlint
  reported 0 warnings and 0 errors. Pending: the `installed-browser` job still uses
  upstream Node 22 and Playwright Chromium on glibc and is skipped on this
  branch; it needs the Hydrogen gate above. The `24.22.3` research replay
  environment is unchanged.
- R0's [Helium r6 preflight](https://github.com/joshuarli/extensions/tree/review/research-cloud-browser)
  is historical negative evidence: the artifact verified, but Cloud did not
  have its musl interpreter or usable sandbox setup; browser launch never passed.
  [bctl retired Helium for Hydrogen](https://github.com/joshuarli/bctl/commit/2c7031630b620e52143bc3bcbcd812d9c31a378d),
  the owner's ungoogled Chromium from chromium-build. Its [roadmap records an
  existing x86-64 r2 archive](https://github.com/joshuarli/bctl/blob/main/docs/roadmap.md);
  no public Hydrogen browser archive or Cloud-accessible qualified pin was found.
  Do not reuse the Helium setup lock. Resume browser proof with a verified,
  Cloud-accessible Hydrogen prebuilt that meets the fleet linkage requirements
  and passes launch, capture and clean shutdown under its normal sandbox.
- R3's [PDF boundary review](https://github.com/joshuarli/extensions/commit/14b8303fd2eafacefb7138ff19e93031dceaf0d8)
  remains separate from the campaign: fixture-only extraction does not qualify
  hostile public PDFs. Production extraction fails closed without approved
  isolation on this host; the Cambridge report has not been captured.
  [Defuddle's image fix](https://github.com/joshuarli/defuddle-rs/commit/fb6d851709c5b398f1900d6abed689a9563e0045)
  remains separate from live capture. The [bzip scout](https://github.com/joshuarli/extensions/blob/c0bb945d7b6a4123f57a674a427669176939305f/docs/research/bzip-pilot-scout.md)
  and [fixture corpus](https://github.com/joshuarli/extensions/tree/ba8761ba55f9eeeec0bffcc96b3d395b8192eebb/research-eval/fixtures)
  prepare R7; they do not qualify live research.
- The [R8 defensive source review](https://github.com/joshuarli/extensions/commit/6c4b63b955dc10fb2a51a3c297811bfe17eeaef2)
  is pre-integration review, not R8 qualification. Reconcile its provenance,
  archive-work and unresolved-resource findings against the integrated code;
  R8's remaining measurement and hostile-input gates remain open.
- **Hydrogen r2 reconciled on Threadripper (2026-12-12): it fails the fleet
  static-musl gate.** `chromium-156.0.8078.79-r2-linux-x86_64-musl.tar.xz`
  (SHA-256 `0103d7fded225b8c03883cb82fd15887939facafaba33d75d7831dcb2fa926e7`)
  matches its `.sha256` and acceptance sidecar. Its `chrome`,
  `chrome_crashpad_handler` and `chrome_sandbox` each request
  `/lib/ld-musl-x86_64.so.1` and need `libc.musl-x86_64.so.1`; `chrome` has 16
  `DT_NEEDED` entries, and the package bundles 69 shared objects, including
  `libstdc++.so.6` and `libgcc_s.so.1`. Stuff's `verify-static-elf` rejects
  all three executables. The sidecar records no producer revision or builder
  image. It was neither launched nor published; as the Helium r6 preflight found,
  Cloud has no musl loader to run it either. Live browser and bzip qualification stay parked
  until chromium-build ships a static Hydrogen. Its
  [static-musl migration](https://github.com/laputa-systems/chromium-build/blob/master/docs/roadmap.md#status)
  now has an amd64 r3 [static sandbox-helper candidate](https://github.com/laputa-systems/chromium-build/pull/59).
  It retains the r2 dynamic `chrome` and Crashpad bytes, so it does not qualify
  the browser. Chromium also loads EGL/GLES and NSS at run time, which static musl cannot
  `dlopen`. Then pin that archive and run A1 in Cloud: the R0 setup check and
  an R3 capture. Host or KVM proof alone does not satisfy the Cloud gates.
- Resume: use the campaign branch. Carry on with the core, offline acquisition
  and independent ready slices while the browser gate is parked. Integrate only
  accepted changes, then run the real bzip pilot when its gates are qualified.
  Witnessed live HTML requires owned Chromium under its normal sandbox on a
  compatible Cloud runtime. Public PDF extraction requires approved isolation;
  actual bzip and expansion also require agreed public egress.

## Charter

Decide and continue within the grant below. Prefer delivering small, working capabilities over process or additional frameworks. One integrator owns shared contracts, package manifests, lockfiles, registry and this roadmap; parallel writers get disjoint scopes and independent worktrees under `.work/wt/`. Use native Codex subagents if supported; otherwise execute serially, without requiring usr, its local hooks, or its bridge. Review each integrated diff and rerun its proof. After each slice, choose the next ready item; if a gate fails twice, diagnose and narrow or park it with evidence and a retry condition. Never weaken a gate or claim blocked tests passed. Record only material decisions and blockers in Status; Git history is the log. Use Conventional Commits with item ID in the body. Full typecheck, lint and tests at R2, R6 and R8; narrow tests per slice.

## Sequence

All named new test paths below are deliverables, not claims that tests already exist. The integrator may rename them in the same change as the proof reference. The narrow test command is `pnpm exec vitest run <path> --maxWorkers=1`. Store scratch and generated outputs under `.work/`.

| ID | Size | Prerequisites | Ownership and deliverable | Acceptance |
| --- | --- | --- | --- | --- |
| R0 | S | none | Integrator: establish clean cloud baseline, inspect existing work, pin owned browser and Defuddle dependencies; add minimal setup/qualification scripts and one loopback capture fixture. | `pnpm install --frozen-lockfile`; `pnpm run typecheck`; `pnpm exec vitest run cli/test extension-onefile/test --maxWorkers=1` (exclude browser-only suites only through their documented configuration); `sh scripts/research-cloud-setup.sh --check`. Time commands and record real verdict. |
| R1 | M | R0 baseline | `research-core/src/operations.ts` and contract tests; integrator locks one operation registry, packet IDs, structured results and error contract. Implement init/status as first actual operations. | `pnpm exec vitest run research-core/test/contract.test.ts --maxWorkers=1`: strict inputs, stable schema, init/reopen, bounded errors. |
| R2 | M | R1 | `research-cli/`, `research-mcp/`, `cli/src/main.ts`, root manifests; generate CLI help and MCP tool schemas from R1. Wire real stdio MCP with a pinned SDK, not a bespoke protocol. | `pnpm exec vitest run research-cli/test/parity.test.ts --maxWorkers=1`: spawn both transports, identical normalized results, malformed inputs rejected before effects, help offline and stdio clean. Run full checks. |
| R3 | L | R1 | `research-acquire/`, Onefile CLI/core and narrow shared browser seam; coordinate Defuddle changes in its own repo. Implement fetch of public HTML/PDF, preserved originals, image localization, metadata and safe offline derivative; atomic persistence through R4 interface. | `pnpm exec vitest run research-acquire/test/capture.test.ts --maxWorkers=1`: real owned browser against fixture, byte-identical images, PDF bytes, missing resource and timeout reporting, no live network on offline read. |
| R4 | M | R1 | `research-core/src/store/`, `research-core/test/store.test.ts`: portable versioned packet, content-addressed snapshots, immutable passage IDs, deduplication, crash/reopen, rebuildable SQLite FTS5. | `pnpm exec vitest run research-core/test/store.test.ts --maxWorkers=1`: duplicates, revisions, killed writer, tampered bytes, rebuild/query equivalence, no lost concurrent writes. |
| R5 | M | R1 | `research-search/`: injectable search adapter, search result import, pagination/limits, deterministic normalized candidates and query history. | `pnpm exec vitest run research-search/test/search.test.ts --maxWorkers=1`: local provider fixture, retry/rate limit, zero results, dedup, citations/URLs preserved, no credentials in output. |
| R6 | M | R2–R5 | Integrator plus evidence lane in `research-core/src/evidence/`: register fetch/search/query/read/claims/verify/export operations, implement claim evidence and coverage reports, regenerate guide and examples. | `pnpm exec vitest run research-core/test/evidence.test.ts research-cli/test/parity.test.ts --maxWorkers=1`: supporting/opposing passages resolve; tampering, stale locator, orphan citation, unverified claim and copied source identified; both transports exercise all operations. Full checks. |
| R7 | L | R6 | `research-agent/` and `research-eval/`: agent instructions, bounded iterative research procedure, fixture journey plus real bzip pilot and expansion. No new model runtime. | `pnpm exec vitest run research-eval/test/journey.test.ts --maxWorkers=1`; documented live pilot command in guide. Require fixture coverage and verification below, demonstrate resumed expansion without refetch of unchanged evidence. |
| R8 | M | R7 | Integrator: hostile-input review, clean cloud rerun, latency/size measurement, docs and cleanup. | `pnpm run check`; `make lint`; `pnpm run test:browser` where the owned browser is qualified; `sh scripts/research-cloud-setup.sh --check`; full journey. No unaddressed reachable data-loss/security defects. |

R2, R3, R4 and R5 can proceed in parallel after R1, with the integrator owning the common interface and registrations; do not let an unavailable browser stop the other three. Split R3 fixture ingestion from real browser qualification if necessary. Shared schema edits are serialized. R6 integrates their outputs rather than adding another storage or orchestration layer.

## Agent-first research prototype

### Goal

From a single research question, an existing coding agent searches broadly and recursively, follows primary sources, archives evidence (including images), reconciles dates and contradictions, and produces a portable, authoritative research packet. Another agent can query or extend that packet without repeating the work. The first target is a fresh Linux Codex Cloud checkout; a laptop is not needed.

### Decisions

- **Owner:** agent-first, CLI and MCP share one core, preserve Onefile/Defuddle and local images, entirely developable in Codex Cloud, use owner-built Chromium binaries. Changes to existing code are allowed where they genuinely unblock the prototype.
- **Prescribed:** keep TypeScript/Node/pnpm and Effect Schema in extensions. Reuse existing Onefile capture and archive format; Rust Defuddle is a pinned executable/library boundary, not a new parser. Reuse `lib/profile-browser.ts` and Onefile's CDP seam where appropriate. No replacement crawler, daemon, web UI, vector database, bespoke agent runtime, local-agent bridge or mandatory paid API.
- **Prescribed:** one typed operation declaration owns ID, description, parameter and result schemas, effects, bounded limits, examples and handler. CLI derives parser/help and JSON invocation from it; MCP derives tool descriptions/input/output schemas and invokes the same handler. Use official MCP SDK stdio transport; pin the dependency after verifying Node compatibility. No shell-out from MCP to CLI, no separate network service, no duplicated business logic. Core operations are callable in process and batchable with bounded concurrency; CLI and MCP are peers. Unknown fields, invalid types and excess budgets fail before side effects. Machine stdout is stable NDJSON, diagnostic stderr separate; usage errors exit 2, execution errors nonzero with typed actionable reason, no-results success. MCP errors map to equivalent typed results. Examples and schema parity are tested.
- **Prescribed:** use only a prebuilt Hydrogen (the owner's ungoogled Chromium) from [chromium-build](https://github.com/laputa-systems/chromium-build), via its releases or an owner-approved artifact location accessible from Codex Cloud. No Helium fallback. Pin the exact artifact URL, digest, architecture and acceptance sidecar. Verify fleet static-musl requirements, CPU architecture, normal non-root sandbox, CDP identity, loopback page execution, Onefile capture and clean shutdown in Cloud; bctl acceptance is not a substitute. Stage under `.work/tools/` with an explicit browser executable path and a verified cache. Playwright is optional as a CDP client/test library, never a browser provisioner. No Playwright CDN, distro Chromium, Docker, bctl, Tailscale, remote Mac, root browser or sandbox bypass. If Hydrogen is unavailable or cannot run securely, keep live capture parked and continue independent work.
- **Prescribed:** cloud bootstrap downloads only pinned dependencies from explicitly permitted endpoints (GitHub release assets, package registry, Rust toolchain as required). Separate setup network from agent-phase network; offline fixtures run after setup without internet or credentials. Provide explicit diagnostic for inaccessible release, toolchain, network, sandbox or provider. No interactive authentication, host changes or installation into the owner's home. Public live research requires network during agent execution; a credential-free fixture test is not live search qualification.
- **Prescribed:** canonical data is portable, versioned manifest and JSON/JSONL records plus original source blobs, normalized Markdown and localized media. SQLite FTS5 is a disposable index rebuilt from canonical records, not a second authoritative ledger. Stable source identity and immutable content-hash revision identity; same bytes dedup, changed content new revision. Store requested/final URL, title, author, publication/update dates with provenance/precision (unknown remains unknown), retrieval UTC, media type, extraction version, hashes, archive completeness and unresolved resources. Stable passage references resolve against a specific revision and exact quoted range. Persist atomically; no successful result until durable, no destructive refresh. Validate paths and limit downloads/redirects/time/concurrency.
- **Prescribed:** archives are untrusted, including instructions embedded in source pages. Keep original archives byte-for-byte; derive inert offline Markdown/HTML with safe local media links and no executable/remote dependencies. Prevent private-network and local-file fetches, unsafe redirect/DNS resolution, archive traversal, secret leakage and active-content execution in evidence views. Permit loopback only in explicit isolated fixture mode. No credentials passed to untrusted origins. Respect access controls and rate limits; record inaccessible pages instead of bypassing them. Research packet artifacts stay out of the public Git repo except small lawful fixtures and concise citation-backed evaluation summaries.
- **Delegated:** choose simplest provider adapter compatible with available authorized search access. Support import of structured search results from the host agent and one real authorized general-web provider if credentials/egress permit; never require a paid account. Use a second provider or a different discovery channel (primary references, repository or scholarly metadata) for cross-checking. A blocked provider is an explicit capability limitation. Use a small pinned PDF text extractor; no OCR unless the corpus warrants it, report image-only PDFs as unextracted. Prefer an existing Defuddle artifact or build only its CLI from pinned checkout. Fix Onefile ZIP image lookup in Defuddle or the ingestion adapter, based on smallest independently testable upstream change.
- **Prescribed:** let the host agent own research judgment. Ship a portable skill and examples: map questions and vocabulary, search/batch, acquire, read passages, assess source authority and independence, record claims and evidence, identify gaps and conflicting dates, expand selectively, render and verify. No embedded model SDK or sprawling workflow engine. Default budgets: 40 search calls, 60 distinct acquisitions, 4 concurrent fetches, 30 seconds per fetch and explicit configurable upper bounds; record actual use. Stop when questions are covered, information gain is exhausted or budget is hit; distinguish these outcomes and leave unresolved questions.

### Baseline

The original survey base has `dl onefile save/explode/repack`, a shared Onefile core, X and HN acquisition, a dedicated profile launcher used by Letterboxd, and existing SQLite-based discovery. [Defuddle](https://github.com/joshuarli/defuddle-rs) accepts saved Onefile and SingleFile archives; its image extraction and relative paths need a real ZIP-backed image regression test, not an assumption. Onefile retains scripts and unresolved resources, so a safe inert derivative is required. Earlier local prototype/check results were not independently available on the remote branch; current integrated work and remaining gates are recorded in Status above.

### Acceptance

- **A1 Cloud:** setup from a new x86-64 Linux cloud checkout, pinned dependencies, owned browser started with normal sandbox, no display or login, local fixture navigated and captured. Exact browser provenance and actual sandbox observations retained; unsupported cloud runtime is not a pass. No fallback downloads or host services.
- **A2 Transport:** actual CLI and stdio MCP client enumerate identical operations/schemas, invoke init/search/fetch/query/read/claim/verify/export/status through the common handler, return equivalent structured records and error classifications. Invalid requests cannot mutate packet. Complete offline help, examples, machine-readable schemas and portable agent guide, including installation/discovery if supported by the host.
- **A3 Archive:** public HTML with JS-rendered text, relative/lazy images, duplicate image bytes, a missing resource, redirects and a PDF fixture. Local Markdown references resolve to byte-exact image copies; preserved original and provenance hashes verify; browser/host internet disabled during offline viewing. Partial capture is distinguishable from success; acquisition failure leaves durable prior work intact.
- **A4 Evidence:** portable packet with `README.md`, `report.md`, `timeline.md`, `manifest.json`, `claims.jsonl`, `sources/` and rebuildable `index.sqlite`. Only canonical records and source blobs are authoritative; reports and search index derive from them. Full-text search supports source/date filters and bounded passage results. Every substantive report assertion has stable claim ID and evidence locator; verification distinguishes broken citation from semantic review. Support/opposition links and uncertainty are first-class. Do not infer independent corroboration from multiple copies of the same origin. Detect missing/tampered blobs, invalid passage offsets and unmatched citations. Humans and agents can inspect packets without a running service.
- **A5 Research:** bzip/bzip2 pilot explores history (bzip versus bzip2), BWT/MTF/entropy coding, format/CRC, implementation, performance, ecosystem, and comparisons; seeks original author documentation, source/release history and papers, traces citation chains. Aim for 20 substantive distinct sources, including at least five primary sources, when available and within budget; explain shortfalls rather than pad. Timeline separates event/publication/capture dates. Benchmark claims specify workload/hardware/version or mark unknown. Every material factual claim has a resolvable passage; contradictions and gaps visible. An independent reviewer samples at least 10 claims, including disputed and historical ones, checks semantic support and provenance, and reports errors for correction. Extend with parallel decompression, preserve old evidence, only acquire new/changed sources; rebuilding index yields same query results. Offline fixture tests include planted contradictory and duplicate sources and missing dates; do not market a fixture-only run as an authoritative live packet.
- **A6 Efficiency:** default read/query limits prevent huge tool responses; batched searches and captures, persisted checkpoints and incremental index updates avoid full rebuild on each call. Measure cold/warm setup, capture latency, storage per source, search/query p50/p95, token footprint and cache hits on fixture and live sample. Optimize only measured bottlenecks after correctness.

### Needs environment

- Actual Codex Cloud fresh bootstrap and sandboxed headless browser: `sh scripts/research-cloud-setup.sh --check`, then R3 capture test. If namespace or loader support is unavailable, park with exact stderr and capability retry condition; never use --no-sandbox. Use only a qualified owned Hydrogen artifact; do not rerun the historical Helium setup.
- Live bzip pilot needs approved egress and authorized search provider or host-agent search import. Run the documented R7 pilot with budget and capture evidence. If unavailable, finish all offline deliverables and explicitly mark the live pilot unqualified, retaining retry instructions. Do not close the live proof as passed.

### Execution boundary and non-goals

Implement, test, and commit on the campaign branch. Open focused changes in extensions, Defuddle and chromium-build only if required by the integration; use upstream tests and separate commits/PRs, no unrelated changes or new browser build in Codex Cloud. Reuse published binaries rather than compiling Chromium. Do not change host settings, global agent policy, credentials, accounts, billing or publish releases without separate authority. Do not fetch private/authenticated material or evade access controls. No remote MCP server or ACLs; stdio/local files suffice. Preserve existing dl commands and browser behavior. New commands are additive; public operation names and schema become stable only at prototype acceptance. Stop only for unresolved hard constraints; keep implementing independent work.

### Reference

- [Onefile CLI](../onefile-cli/README.md), [archive format](../extension-onefile/FORMAT.md), [shared launcher](../lib/profile-browser.ts), [existing CLI registry](../cli/src/main.ts), [Defuddle](https://github.com/joshuarli/defuddle-rs).
- Borrow gap-driven iteration from [Jina DeepResearch](https://github.com/jina-ai/node-DeepResearch), source/claim verification and persistent vault concepts from [Hyperresearch](https://github.com/jordan-gibbs/hyperresearch), and harness ideas from [SearchClaw](https://github.com/RUC-NLPIR/SearchClaw). Survey their actual code/license if copying; no dependency or parity requirement.
- Owner's [agent-first CLI guide](https://github.com/joshuarli/usr/blob/main/dotfiles/base/.agents/skills/agent-first-cli/SKILL.md) and [campaign mechanics](https://github.com/joshuarli/usr/blob/main/dotfiles/base/.agents/skills/orchestrate/references/campaigns.md) are reference conventions, not runtime prerequisites.

## Later

Existing deferred work remains in TODO.md. After the prototype, consider richer source adapters or semantic indexing only if evaluation shows gaps.
