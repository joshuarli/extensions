// Corpus integrity smoke only; this is not an R7 implementation or live journey test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const here = new URL('./', import.meta.url);
const read = (name) => readFileSync(new URL(name, here));
const corpus = JSON.parse(read('corpus.json'));
const expected = JSON.parse(read('expected.json'));

test('synthetic journey facts and passage bytes are internally consistent', () => {
  const sources = new Map(corpus.sources.map((source) => [source.id, source]));
  assert.equal(sources.size, corpus.sources.length);
  const bytes = new Map();
  for (const source of sources.values()) {
    const body = read(source.file);
    assert.equal(body.length, source.bytes, source.id);
    assert.equal(createHash('sha256').update(body).digest('hex'), source.sha256, source.id);
    bytes.set(source.id, body);
  }
  for (const edge of expected.evidence) {
    const body = bytes.get(edge.source);
    assert.ok(body, edge.source);
    const [start, end] = edge.byte_range;
    assert.ok(Number.isInteger(start) && start >= 0 && end > start && end <= body.length);
    assert.equal(body.subarray(start, end).toString('utf8'), edge.quote);
    assert.ok(expected.claims.some((claim) => claim.id === edge.claim));
  }
  assert.deepEqual(bytes.get('author'), bytes.get('mirror'));
  assert.equal(sources.get('author').origin, sources.get('mirror').origin);
  assert.deepEqual(expected.independence.initial_release_support_origins, ['origin-author']);
  assert.equal(sources.get('undated').publication_date, null);
  assert.deepEqual(expected.unknown_publication_dates, ['undated']);
  const dateEdges = expected.evidence.filter((edge) => edge.claim === 'release-date');
  assert.ok(dateEdges.some((edge) => edge.relation === 'supports' && edge.quote.includes('2001-04-12')));
  assert.ok(dateEdges.some((edge) => edge.relation === 'contradicts' && edge.quote.includes('2001-04-13')));
  assert.ok(expected.evidence.some((edge) => edge.claim === 'block-checksum' && edge.relation === 'supports'));
  const [initial, resume] = corpus.phases;
  assert.deepEqual(resume.discover, expected.resume.new_sources);
  assert.deepEqual(initial.discover, expected.resume.unchanged_sources);
  assert.deepEqual(resume.retain_unchanged, initial.discover);
  assert.deepEqual(expected.resume.reacquire_unchanged, []);
  assert.equal(expected.resume.preserve_initial_evidence, true);
  assert.ok(resume.discover.every((id) => sources.has(id) && !initial.discover.includes(id)));
});
