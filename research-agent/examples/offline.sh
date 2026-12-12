#!/bin/sh
# Synthetic evidence on the real offline CLI. Run from the repository root.
set -eu
: "${RESEARCH_DEFUDDLE:?Set the approved absolute Defuddle executable path}"
: "${RESEARCH_DEFUDDLE_SHA256:?Set the approved Defuddle SHA-256 digest}"

scratch=$(mktemp -d "${TMPDIR:-/tmp}/research-example.XXXXXX")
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
  outcome=$(node cli/src/cli.ts research "$@")
  printf '%s\n' "$outcome" | jaq -ce 'if .ok then .result else error(.error.message) end'
}

ingest() { dl ingest-onefile --directory "$packet" --archive "$scratch/$1.u.zip.html"; }

raw_hash() {
  sum=$(sha256sum "$scratch/$1.u.zip.html")
  printf '%s\n' "${sum%% *}"
}

passage() {
  matches=$(dl query --directory "$packet" --text "harbor rescue signal" --derivativeId "$1")
  locator=$(printf '%s\n' "$matches" | jaq -ce --arg directory "$packet" "
    select(.kind == \"complete\") | .passages[0] | select(type == \"object\") |
    {directory: \$directory, derivativeId, startByte, endByte}")
  dl read --input-json "$locator"
}

dl init --directory "$packet" --question "Did the harbor rescue signal remain visible?" >/dev/null
leads=$(jaq -cn --arg directory "$packet" "{
  directory: \$directory, importId: \"trial-leads\", query: \"harbor rescue signal\",
  results: [{url:\"https://example.com/guide/trial\", title:\"Trial observations\"},
            {url:\"https://example.org/guide/trial\", title:\"Separate trial observations\"}]}")
imported=$(dl import-search --input-json "$leads")
printf '%s\n' "$imported" | jaq -e '.source == "host-agent" and .calls == 0' >/dev/null

support=$(ingest support)
opposition=$(ingest opposition)
index=$(dl reindex --directory "$packet")
printf '%s\n' "$index" | jaq -e '.derivatives == 2' >/dev/null
support_id=$(printf '%s\n' "$support" | jaq -er '.derivative.derivativeId')
opposition_id=$(printf '%s\n' "$opposition" | jaq -er '.derivative.derivativeId')
supports=$(passage "$support_id")
opposes=$(passage "$opposition_id")
printf '%s\n' "$supports" | jaq -e '.passage | contains("remained visible throughout the trial")' >/dev/null
printf '%s\n' "$opposes" | jaq -e '.passage | contains("was obscured during the trial")' >/dev/null
claim=$(jaq -cn --arg directory "$packet" --argjson a "$supports" --argjson b "$opposes" "
  def ref(\$relation): {sourceId, revisionId, derivativeId, rawSha256, sha256, startByte, endByte, passage, relation: \$relation};
  {directory:\$directory, id:\"trial\", text:\"The signal remained visible during the trial.\", eventDate:null,
   references:[(\$a | ref(\"supports\")), (\$b | ref(\"opposes\"))]}")
claimed=$(dl claim --input-json "$claim")
printf '%s\n' "$claimed" | jaq -e '.supportingGroups == 1 and .opposingGroups == 1' >/dev/null
verified=$(dl verify --directory "$packet" --id trial)
printf '%s\n' "$verified" | jaq -e '.mechanicalIntegrity == "verified" and .semanticReview == "unreviewed"' >/dev/null

# Reopen through fresh CLI processes. Skip the unchanged archive by raw hash.
dl status --directory "$packet" >/dev/null
saved=$(dl read-search --directory "$packet" --importId trial-leads)
printf '%s\n' "$saved" | jaq -e '.calls == 0' >/dev/null
archived_opposition=$(printf '%s\n' "$opposition" | jaq -er '.revision.sha256')
archived_support=$(printf '%s\n' "$support" | jaq -er '.revision.sha256')
current_opposition=$(raw_hash opposition)
current_support=$(raw_hash support-new)
test "$archived_opposition" = "$current_opposition"
test "$archived_support" != "$current_support"
changed=$(ingest support-new)
jaq -en --argjson old "$support" --argjson new "$changed" "
  \$old.revision.sourceId == \$new.revision.sourceId and
  \$old.revision.revisionId != \$new.revision.revisionId and
  \$old.derivative.derivativeId != \$new.derivative.derivativeId" >/dev/null
stale=$(dl query --directory "$packet" --text "harbor rescue signal")
printf '%s\n' "$stale" | jaq -e '.kind == "index-stale"' >/dev/null
rebuilt=$(dl reindex --directory "$packet")
printf '%s\n' "$rebuilt" | jaq -e '.derivatives == 3' >/dev/null
reopened=$(dl verify --directory "$packet" --id trial)
test "$reopened" = "$verified"
original_passage=$(passage "$support_id")
test "$original_passage" = "$supports"
dl export --directory "$packet" --id trial >"$scratch/export.json"
printf 'Packet: %s\nReturn-only report and timeline: %s\n' "$packet" "$scratch/export.json"
