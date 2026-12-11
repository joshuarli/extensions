# Synthetic Fenpack offline acceptance

The [synthetic Fenpack corpus](fixtures/README.md) is the exact fixture from
`ba8761ba55f9eeeec0bffcc96b3d395b8192eebb`; it is fictional and offline.
Its smoke test checks corpus hashes, byte ranges and oracle consistency only:

```sh
node --test research-eval/fixtures/smoke.test.mjs
```

With Node 24 and the repository's frozen pnpm install, run the driver:

```sh
node research-eval/journey.mjs
```

The driver starts the shipped `dl` entry point and the MCP SDK stdio server
as separate processes in disposable directories under `.work/`. It compares
the advertised operation declarations, creates a packet through each route,
and reopens each through its peer. It moves the CLI-created packet and checks
that fresh processes on both routes return the same manifest, leave its bytes
intact, and agree that the old path is missing.

The JSON verdict is currently **not-qualified**. Exit 2 means the available
packet checks passed and the evidence journey still needs R6. Exit 1 records
a failed check or missing runtime dependency. `verified` lists observations
from the real processes. `expectedFixture` describes fixture inputs and oracle
facts. It is never counted as observed research output. The driver uses the
accepted registry only through the public transports. Its fixture byte and
quote checks and its generic JSON/stdio calls are ready for the settled R6
command mapping.

## Remaining acceptance

A missing command, missing tool, stale index, zero comparisons, matching
errors, unavailable dependency, or unexecuted control prevents qualification.
For index checks use the integrated R4 verification and a known-positive
query before interpreting empty results.

1. **Initial journey.** With isolated scratch storage and no network, execute
   the integrated operations using the first four named fixtures. Assert
   actual calls and returned identities, not only expected JSON. `release-date`
   retains author support and chronicle opposition; author and identical mirror
   count as one origin, not two. `undated` has unknown publication date even
   though its retrieval date is known. Resolve every citation against its exact
   source, raw revision, derivative, digest, half-open byte range and text;
   independently review whether each passage actually supports or opposes the
   claim. Verify the safe output does not execute or embed archived content.
2. **Resume and derivatives.** Checkpoint, reopen in a fresh process, then
   add the independent decoder note for checksum support. Record acquisition
   calls: unchanged initial sources must not be downloaded again. Original
   citation identities and bytes remain identical. Use an independently authored
   pair of different UTF-8 derivatives for the same raw revision; verify both
   in one journey, preserve each `(revisionId, derivativeId, startByte, endByte)`
   locator across resume, and reject a swapped derivative, stale digest or
   modified passage. Group derivatives by their actual source and origin;
   they are not independent witnesses merely because extraction differs.
3. **Index and failures.** Rebuild from canonical records and repeat nonempty
   known-positive queries with unchanged locators and results. A deliberately
   stale or falsified index and a forced false-empty result must fail or report
   an explicit blocked/stale state, never pass as a legitimate empty result.
   Also exercise missing command, unknown source, tampered bytes, missing
   derivative and unlinked claim; each must fail closed or remain explicitly
   unverified. An ordinary positive control must pass through the same path.
4. **Review and handoff.** Check safe report and timeline preserve support and
   opposition, original-versus-mirror identity, all three date meanings and
   unresolved semantics. Repeat identical inputs for byte-identical output.
   A blind reviewer checks claims against passages without the bzip scout's
   conclusions. Report capability gaps and actual counts, not a successful
   live pilot.

Register and review the offline import and subsequent R6 operation schemas
before wiring these steps. Translate actual returned locators and observed
acquisition calls into the fixture labels and compare them independently
through both routes. Feed only the initial four inputs before checkpoint
and the expansion input on resume.

This run covers the synthetic offline pilot. The real browser and capture,
live bzip research, and full R7 gate remain open. The
[Cambridge PDF](https://www.cl.cam.ac.uk/teaching/0102/DSAlgs/SRC-124.pdf)
is a future live input.
