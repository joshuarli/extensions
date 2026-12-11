#!/usr/bin/env bash
# Synthetic evidence on the real offline CLI. Run from the repository root.
set -euo pipefail
: "${RESEARCH_DEFUDDLE:?Set the approved absolute Defuddle executable path}"
: "${RESEARCH_PANDOC:?Set the approved absolute Pandoc executable path}"
: "${RESEARCH_DEFUDDLE_SHA256:?Set the approved Defuddle SHA-256 digest}"
: "${RESEARCH_PANDOC_SHA256:?Set the approved Pandoc SHA-256 digest}"

scratch=$(mktemp -d)
scratch=$(cd "$scratch" && pwd -P)
packet="$scratch/packet"
printf 'Scratch directory: %s\n' "$scratch" >&2

node --input-type=module - "$scratch" <<'JS'
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildPolyglot } from "./onefile-core/src/polyglot.ts";

const root = process.argv[2];
for (const [file, host, finding] of [
  ["support", "example.com", "The harbor rescue signal remained visible throughout the trial."],
  ["opposition", "example.org", "The harbor rescue signal was obscured during the trial."],
  ["support-new", "example.com", "The harbor rescue signal remained visible until twilight in a second trial."],
]) {
  const { fileBytes } = buildPolyglot({
    pageHtml: '<!doctype html><html><head><title>Trial observations</title></head><body><article>' +
      "<h1>Trial observations</h1><p>" + finding + " The observer recorded the result on a paper chart. " +
      "These synthetic notes describe a bounded exercise about comparing passages from two sources.</p>" +
      "<p>The two reports use separate observations of the same demonstration. Both reports remain available " +
      "for review so that an agent can explain the disagreement using the exact text.</p></article></body></html>",
    sourceUrl: "https://" + host + "/guide/trial",
    capturedAtMs: 1700000000000,
    resources: [], unresolved: [], loaderSource: "",
  });
  await writeFile(join(root, file + ".u.zip.html"), fileBytes);
}
JS

dl() {
  node cli/src/cli.ts research "$@" | jq -ce 'if .ok then .result else error(.error.message) end'
}

ingest() { dl ingest-onefile --directory "$packet" --archive "$scratch/$1.u.zip.html"; }

raw_hash() { sha256sum "$scratch/$1.u.zip.html" | cut -d' ' -f1; }

passage() {
  local hit
  hit=$(dl query --directory "$packet" --text "harbor rescue signal" --derivativeId "$1" |
    jq -ce 'select(.kind == "complete") | .passages[0] | select(type == "object")')
  dl read --input-json "$(jq -cn --arg directory "$packet" --argjson hit "$hit"     '$hit | {directory: $directory, derivativeId, startByte, endByte}')"
}

dl init --directory "$packet" --question "Did the harbor rescue signal remain visible?" >/dev/null
dl import-search --input-json "$(jq -cn --arg directory "$packet" '{
  directory: $directory, importId: "trial-leads", query: "harbor rescue signal",
  results: [{url:"https://example.com/guide/trial", title:"Trial observations"},
            {url:"https://example.org/guide/trial", title:"Separate trial observations"}]
}')" | jq -e '.source == "host-agent" and .calls == 0' >/dev/null

support=$(ingest support)
opposition=$(ingest opposition)
dl reindex --directory "$packet" | jq -e '.derivatives == 2' >/dev/null
supports=$(passage "$(jq -er '.derivative.derivativeId' <<<"$support")")
opposes=$(passage "$(jq -er '.derivative.derivativeId' <<<"$opposition")")
jq -e '.passage | contains("remained visible throughout the trial")' <<<"$supports" >/dev/null
jq -e '.passage | contains("was obscured during the trial")' <<<"$opposes" >/dev/null
claim=$(jq -cn --arg directory "$packet" --argjson a "$supports" --argjson b "$opposes" '
  def ref($relation): {sourceId, revisionId, derivativeId, rawSha256, sha256, startByte, endByte, passage, relation: $relation};
  {directory:$directory, id:"trial", text:"The signal remained visible during the trial.", eventDate:null,
   references:[($a | ref("supports")), ($b | ref("opposes"))]}')
dl claim --input-json "$claim" | jq -e '.supportingGroups == 1 and .opposingGroups == 1' >/dev/null
verified=$(dl verify --directory "$packet" --id trial)
jq -e '.mechanicalIntegrity == "verified" and .semanticReview == "unreviewed"' <<<"$verified" >/dev/null

# Reopen through fresh CLI processes. Skip the unchanged archive by raw hash.
dl status --directory "$packet" >/dev/null
dl read-search --directory "$packet" --importId trial-leads | jq -e '.calls == 0' >/dev/null
test "$(jq -er '.revision.sha256' <<<"$opposition")" = "$(raw_hash opposition)"
test "$(jq -er '.revision.sha256' <<<"$support")" != "$(raw_hash support-new)"
changed=$(ingest support-new)
jq -en --argjson old "$support" --argjson new "$changed" '
  $old.revision.sourceId == $new.revision.sourceId and
  $old.revision.revisionId != $new.revision.revisionId and
  $old.derivative.derivativeId != $new.derivative.derivativeId' >/dev/null
dl query --directory "$packet" --text "harbor rescue signal" | jq -e '.kind == "index-stale"' >/dev/null
dl reindex --directory "$packet" | jq -e '.derivatives == 3' >/dev/null
test "$(dl verify --directory "$packet" --id trial)" = "$verified"
test "$(passage "$(jq -er '.derivative.derivativeId' <<<"$support")")" = "$supports"
dl export --directory "$packet" --id trial >"$scratch/export.json"
printf 'Packet: %s\nReturn-only report and timeline: %s\n' "$packet" "$scratch/export.json"
