# Bzip pilot: provisional discovery and blind-review plan

This is a seed for R7, not the live pilot or a verified research packet. The
research-cloud plan at `e02a17d0276aaf6b0ecd1bb2662da447014a4e1b` targets 20
substantive sources, including five primary sources when available, within its
budget. This short list is not a source-count result. Preserve the eventual
pilot's own searches, evidence and unresolved questions.

## Discover independently

1. Search the open web for `Julian Seward bzip 0.15 bzip2 0.1 release` and
   `Burrows Wheeler SRC 124`. Follow results to their authors and publishers.
2. Start separately at [Sourceware's release index](https://sourceware.org/pub/bzip2/)
   and [Seward's 1.0.8 manual](https://sourceware.org/bzip2/manual/manual.html).
   Follow their source, history and further-reading links. Compare these with
   the [Library of Congress catalog](https://www.loc.gov/preservation/digital/formats/fdd/fdd000600.shtml)
   and [Crossref's DOI metadata](https://api.crossref.org/works/10.1145/77556.77566).
   Record which route discovered each item; a common source cited twice is not
   independent corroboration.

## Candidate sources and open checks

- **Author, early history:** [AFNI's reproduction of Seward's bzip2 0.1 README and manual](https://afni.nimh.nih.gov/pub/dist/doc/program_help/README.bzip2.html)
  contains dated author entries for 1996 versions 0.15 and 0.21 and 1997
  bzip2 0.1. AFNI is a later host of the author's text, not a second author
  witness. Compare the [1998-07-04 archived author homepage capture](https://web.archive.org/web/19980704181204/http://www.muraroa.demon.co.uk/)
  and [Sourceware's historical tarball index](https://sourceware.org/pub/bzip2/).
  The index's 2019 file timestamps are hosting dates, not original release dates.
- **Author, stable version:** [Seward's bzip2 and libbzip2 manual, 1.0.8, 2019-07-13](https://sourceware.org/bzip2/manual/manual.html)
  covers CLI, memory, block recovery and licensing. Compare its versioned
  text with the earlier README rather than treating the versions as identical.
- **Release and source history:** [Mark Wielaard's 1.0.8 release announcement, 2019-07-13](https://sourceware.org/legacy-ml/bzip2-devel/2019-q3/msg00031.html)
  describes the selector compatibility change and links the public test suite.
  The [Sourceware stable Git repository](https://sourceware.org/git/bzip2.git)
  advertised annotated tag `bzip2-1.0.8` as `75a94bea3918e612b879d6a11ca64b8689526147`,
  peeling to commit `6a8690fc8d26c815e798c588f796eabe9d684cf0` on 2026-12-11.
  Inspect the tagged source and tests during the pilot; this scout ran no code.
- **Maintainers:** [Federico Mena Quintero's 2019-06-04 account](https://viruta.org/maintaining-bzip2.html)
  and [2021-06-03 experimental-repository handoff](https://viruta.org/bzip2-changing-maintainership.html)
  are first-person accounts. Compare the latter with the catalog's 2021
  Sourceware-maintainer wording. Check which repository each statement names.
  The [GitLab project](https://gitlab.com/bzip2/bzip2) currently labels itself
  archived and describes a v1.1+ fork; do not treat it as a mirror of stable HEAD.
- **Compression research:** [Burrows and Wheeler, *A Block-sorting Lossless Data Compression Algorithm*, SRC Research Report 124](https://ftp.zx.net.nz/pub/archive/ftp.digital.com/pub/DEC/SRC/research-reports/abstracts/old/src-rr-124.html),
  dated 1994-05-10. This is a preservation mirror of the authors' report
  abstract, not an independent experiment. Find the full report and distinguish
  BWT from the complete bzip2 pipeline. [Hirschberg and Lelewer, *Efficient decoding of prefix codes*](https://doi.org/10.1145/77556.77566)
  is a separate 1990 academic lead. Crossref supplies bibliographic metadata;
  the paper's relevance to a particular bzip2 implementation remains to verify.
- **Format lead and catalog:** [Joe Tsai's unofficial format document at repository revision `39efe44ab707ffd2c1ef32cc7dbebfe584718686`](https://raw.githubusercontent.com/dsnet/compress/39efe44ab707ffd2c1ef32cc7dbebfe584718686/doc/bzip2-format.pdf)
  is a secondary format description, not a formal standard. The Library of
  Congress entry is preliminary, last significant update 2023-01-26. Test its
  reported early date and maintainer timeline against the author sources, and
  compare its licensing and error-detection uncertainty with versioned text.

The author's performance comparisons are leads, not benchmark results. Seek
workload, hardware, versions and methodology before comparing implementations.
Do not infer patent status from the author's qualified statement.

## Probe access without treating it as qualification

On 2026-12-11, host-agent web search and source-page lookup returned results.
Direct unauthenticated HTTPS probes returned 200 for the Sourceware manual and
release announcement, AFNI README, GitLab project, Library of Congress,
Crossref metadata, the pinned raw format PDF URL, and the report abstract
mirror. The Wayback homepage returned 200 and a bounded GET exposed page text;
the web lookup tool could not open that same URL. Direct HEAD requests to the
HP-hosted report PDF returned 503 and to the ACM DOI page returned 403. These
are observations of individual routes at this time, not proof of permanent
unavailability or permission to bypass either endpoint. No paper or archive
was saved. None of these probes qualifies the future prototype's search,
capture, citation resolution or offline reading path.

## Real-PDF and resume candidates

The [Cambridge copy of SRC Report 124](https://www.cl.cam.ac.uk/teaching/0102/DSAlgs/SRC-124.pdf)
was accessible with extractable text. Use it to exercise actual PDF intake when
that gate is ready. Section 2 gives the reversible transform; section 6 and
Table 3 benchmark the authors' Algorithm C/D and comparison programs on
fourteen Calgary Corpus files, using CPU time excluding I/O on a DECstation.
These are not bzip2 benchmark results. Keep the full report out of the public
repository. This lookup is a discovery check, not prototype capture.

After the initial packet is sealed, try a genuinely new question: how did
parallel decompression differ between these tools for concatenated streams
and an ordinary single stream? Compare [Gilchrist's pbzip2 1.1.13 README,
§4](https://sources.debian.org/src/pbzip2/1.1.13-1.1/README/) (separate complete
streams and the implementation's ordinary single-stream limitation) with
[Ersek's first-person lbzip2 account](https://debaday.debian.net/2009/11/12/lbzip2-parallel-bzip2-utility/index.html)
(single-stream and non-seekable input motivation). Treat each as a
version-scoped account, not a universal format claim or current speed result.
Check that unchanged baseline evidence keeps its original locators and is
not downloaded again. Do not give these provisional conclusions to the blind
reviewer before the independent sample.

## Blind review sample

After the live R7 packet exists, give a reviewer its claim IDs and cited
passages without this scout's provisional conclusions. Ask the reviewer to
sample at least one claim for each question and record support, contradiction,
source identity, version, date precision and locator. Require correction or an
explicit unresolved disposition before acceptance.

1. Which program and version does each early date actually identify?
2. What does the evidence establish about bzip and bzip2 compatibility?
3. Which coding changes and stated reasons are supported for each version?
4. Who maintained which repository, and during what interval?
5. What did the 1.0.7 and 1.0.8 selector changes do?
6. Which operations belong to BWT itself, and which are later coding stages?
7. What do primary and secondary sources support about stream and block CRCs?
8. Which format statements are specifications, implementation observations or inferences?
9. Which license statement applies to the specific release being described?
10. Do performance claims name the workload, hardware, version and method?

Include opposing passages and deliberately duplicate sources in the later
evaluation. Ask the reviewer to identify missing evidence rather than fill a
gap from this seed. Preserve event, publication and capture dates separately.
