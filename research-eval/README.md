# Synthetic Fenpack offline acceptance

The [synthetic Fenpack corpus](fixtures/README.md) is the exact fixture from
`ba8761ba55f9eeeec0bffcc96b3d395b8192eebb`; it is fictional and offline.
Its smoke test checks corpus hashes, byte ranges and oracle consistency only:

```sh
node --test research-eval/fixtures/smoke.test.mjs
```

Use Node 24, the repository's frozen pnpm install, and the qualified local
Defuddle and Pandoc executables from the
[Onefile evidence replay](../research-acquire/README.md):

```sh
export RESEARCH_DEFUDDLE=/absolute/path/to/defuddle
export RESEARCH_PANDOC=/absolute/path/to/pandoc
node research-eval/journey.mjs
```

The driver starts the shipped `dl` entry point and the MCP SDK stdio server
as separate processes in disposable directories under `.work/`. The Onefile
builder wraps the unchanged fixture prose in local appended archives. The
author and mirror use separate synthetic hostnames. Both routes resolve exact
canonical bytes for the planted quotes. The driver checks the rendered claims,
then moves the packet after removing the initial acquisition inputs. Fresh
processes reopen it, import only the expansion lead, and check that old
citations and exports survive index rebuild. An initial identical-ingest replay
is a separate control before the move.

Exit 0 is a qualified verdict, exit 2 lists unmet acceptance criteria, and
exit 1 records an execution failure, missing tool configuration, or failed
assertion. `verified` records observations from the public routes. The R6
snapshot `ce73fe64874a2bc4132b7382b701ece71564ed05` reports two supporting
copy groups for one author and its mirror. The fixture requires one. The
text is byte-identical before capture, and the real Onefile wrappers differ
because they carry different source URLs. The export timeline also leaves
source-labeled publication days unknown. The ingestion receipt and canonical
derivative retain the original capture timestamp. Retrieval stays unknown
because the offline fixture supplies no independently observed retrieval
timestamp. The copy-group and publication discrepancies retain the
**not-qualified** verdict.

## Remaining acceptance

A missing command, missing tool, stale index, zero comparisons, matching
errors, unavailable dependency, or unexecuted control prevents qualification.
For index checks use the integrated R4 verification and a known-positive
query before interpreting empty results.

1. **Initial journey.** With isolated scratch storage and no network, execute
   the integrated operations using the first four named fixtures. Assert
   actual calls and returned identities, not only expected JSON. `release-date`
   retains author support and chronicle opposition; author and identical mirror
   count as one origin, not two. `undated` has a known capture timestamp and
   unknown publication and retrieval dates. Resolve every citation against its exact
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
   opposition, original-versus-mirror identity, separation of publication,
   capture, retrieval, and claim-event dates, and
   unresolved semantics. Repeat identical inputs for byte-identical output.
   A blind reviewer checks claims against passages without the bzip scout's
   conclusions. Report capability gaps and actual counts, not a successful
   live pilot.

## Same raw revision control

Run this independently of the mirror and timeline checks:

```sh
node research-eval/journey.mjs --same-revision
```

The control first uses the primary `RESEARCH_DEFUDDLE` and `RESEARCH_PANDOC`
pair. To attempt qualification, supply a second qualified pair as
`R7_ALTERNATE_DEFUDDLE` and `R7_ALTERNATE_PANDOC` with both paths absolute.
Set `R7_ALTERNATE_PROVENANCE` to the documented source revision or release
and build information for that pair. One executable may be shared. The driver
hashes the actual images independently and compares their combined digest
with the producer fingerprint returned by each public ingestion call.

Both producers receive the same local Onefile bytes and the same requested
and saved URL. The extracted prose itself must differ after disregarding
whitespace. Copying an executable or changing provenance text alone cannot
qualify the control. The claim keeps both byte-range locators and must verify
as one supporting group. The unmodified source blob and both locators are
checked again after removing the input archive and moving the packet. These
checks use fresh CLI and MCP processes with extractor configuration removed.

Exit 0 qualifies this control only. Missing alternate artifacts, identical
executable images, or equivalent extracted prose produce a
`not-qualified` verdict and exit 2. Any available locator checks still run.

The current Cloud lane has the qualified Defuddle source tree at
`9c2bfcd63c99773afa6aa25a595cabf4c854bd80` and Pandoc 3.1.11.1. The cached
pre-sidecar Defuddle build at `20c925702085702fc21a143831e49b08b2933d22`
was used as a text-only historical diagnostic. Both builds returned the same
extracted-text SHA-256
`489df7e02e43994fffe57d9afb06aa293b850c76c0c4cc0e1bd16c509f22b4d8`
and distinct derivative IDs. Both IDs survived a move and resolved as one
supporting group. The remaining input is a second qualified producer that
yields demonstrably different prose from the same archive.

This run covers the synthetic offline pilot. The real browser and capture,
live bzip research, and full R7 gate remain open. The
[Cambridge PDF](https://www.cl.cam.ac.uk/teaching/0102/DSAlgs/SRC-124.pdf)
is a future live input.
