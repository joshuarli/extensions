# Synthetic offline research journey

This is a fixed input corpus and a separately reviewable expected outcome for
R7, not a research packet, product operation schema, live search test, or
implementation of the research journey. All five short text files are original,
synthetic material written for this fixture; Fenpack and its history are
fictional. No external prose, archives, network, or credentials are needed.

Replay the initial phase with the four named local sources in `corpus.json`.
The source metadata distinguishes a publication date (including explicit
unknown) from the fixed capture date; event dates appear only in passages.
Treat `mirror` as a second host of the author's entire identical text, not a
second independent witness. The chronicle disagrees about the event date. Do
not resolve the disagreement merely by counting copies. The undated note can
support a claim, but its capture date must not become its publication date.

Checkpoint the resulting evidence, then replay the resume phase using only its
newly discovered source. Preserve initial claim/evidence links and source
revisions; acquire the new source and do not rediscover or reacquire any of the
four unchanged sources. The new independent decoder note adds checksum
support. `expected.json` records the minimum semantic outcomes and relations;
its byte ranges are zero-based half-open offsets into UTF-8 source bytes, not
required product locator formats. IDs here are fixture labels. The immutable
SHA-256 and byte lengths in `corpus.json` identify exact local inputs. A future
journey test should translate the facts to the then-current core interface,
verify locators and semantic relations independently, and observe acquisition
calls across resume. Rebuilding a search index must preserve the results; this
fixture alone does not test an index or a real agent.

Run the one dependency-free integrity smoke from the repository root:

```sh
node --test research-eval/fixtures/smoke.test.mjs
```

A pass checks fixture bytes and oracle consistency only; it does not qualify
R7, a real browser, capture, live bzip research, or resumed product behavior.
