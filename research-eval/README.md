# Offline journey: acceptance rubric, not an implementation

The [synthetic Fenpack corpus](fixtures/README.md) is the exact fixture from
`ba8761ba55f9eeeec0bffcc96b3d395b8192eebb`; it is fictional and offline.
Its smoke test checks corpus hashes, byte ranges and oracle consistency only:

```sh
node --test research-eval/fixtures/smoke.test.mjs
```

The following is a **future acceptance rubric** for the real integrated
interface. It does not create a driver or implement missing operations. Until
all steps can invoke the actual registered public operations and independently
check their results, its outcome is **blocked**, never pass or skip-as-pass.
A missing command, missing tool, stale/empty index, zero comparisons, matching
errors, unavailable callback or unexecuted control is a failure to qualify;
record the exact gate and do not substitute a fixture-only result. In particular,
the known R4 false-empty cache issue must be fixed and independently checked
before an empty query result can be trusted.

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

The qualified browser and real capture, independent R6 evidence integration,
actual command and transport parity, resumed live bzip research, and full R7
gate remain separate prerequisites. The [Cambridge PDF](https://www.cl.cam.ac.uk/teaching/0102/DSAlgs/SRC-124.pdf)
is a future live input link only; no copy is part of this fixture.
