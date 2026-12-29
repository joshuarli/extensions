##! Join local file outcomes to the export's ordered media jobs.

use media

type Download = {filename: Str, bytes: Int, sha256: Str}
type Skip = {filename: Str, bytes: Int}
type Failure = {filename: Str, error: Str}
type Outcome = {downloadedDetails: List[Download], skipped: List[Skip], failed: List[Failure]}
type Input = {jobs: List[media.Job], result: Outcome}

let input = json.decode(io.stdin_text()?)?.require(Input)?
var downloaded: Map[Download] = {}
var skipped: Map[Skip] = {}
var failed: Map[Failure] = {}
for item in input.result.downloadedDetails { downloaded[item.filename] = item }
for item in input.result.skipped { skipped[item.filename] = item }
for item in input.result.failed { failed[item.filename] = item }
for job in input.jobs {
  let name = job.filename
  var entry: Map[Any] = {tweet_id: job.tweet_id, index: job.index, filename: name, url: job.url}
  if name in downloaded {
    entry["status"] = "downloaded"
    entry["bytes"] = downloaded[name].bytes
    entry["sha256"] = downloaded[name].sha256
  } else if name in skipped {
    entry["status"] = "skipped"
    entry["bytes"] = skipped[name].bytes
  } else if name in failed {
    entry["status"] = "failed"
    entry["error"] = failed[name].error
  } else {
    entry["status"] = "present"
  }
  print (json.encode(entry)?)
}
