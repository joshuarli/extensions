##! Ask X for posts that archived replies answer but the archive lacks.

use browser
use control
use model
use store

const ATTEMPTS = 6
const FAILURES = 10
const BATCH = 100

## Posts found, requests that failed, posts that X says are gone, and posts given up on.
export type Tally = {stored: Int, fetched: Int, failed: Int, gone: Int}

type Answer = {reply: browser.Reply, thread: model.Thread}

## Fetch one post for a single-post download. The post lands in its
## author's archive, created on first use, so the media pipeline below
## sees exactly one post's jobs.
export proc fetch_post(tab: browser.Tab, id: Str, at: Str) -> Result[model.Saved, Error] {
  let reply = browser.graphql(tab, f"i/web/status/{id}", "TweetDetail", {focalTweetId: id})?
  let decoded = model.thread(reply.body, id, tab.viewer, reply.at)?
  fail f"X could not find post {id}." unless decoded.found
  let found = if ! decoded.own.is_empty() { decoded.own[0] } else if ! decoded.ancestors.is_empty() { decoded.ancestors[0] } else { null }
  fail f"X did not return post {id}." if found == null
  found
}

proc fetch(tab: browser.Tab, archive: store.Store, id: Str) -> Result[Answer, Error] {
  let reply = browser.graphql(tab, f"i/web/status/{id}", "TweetDetail", {focalTweetId: id})?
  let thread = model.thread(reply.body, id, archive.user, reply.at)?
  fail "the page did not include the requested post" unless thread.found or thread.unavailable
  Answer(reply:, thread:)
}

## Fill reply threads. Each post is asked for at most six times over all runs.
export proc fill(tab: browser.Tab, archive: store.Store) -> Result[Tally, Error] {
  let run_ = tab.run_
  var tally = Tally(stored: 0, fetched: 0, failed: 0, gone: 0)
  var failures = 0
  var tried: Set[Str] = set.empty()
  while true {
    let work = [id for id in store.missing(archive, BATCH + tried.len(), ATTEMPTS)? if id not in tried]
    return tally if work.is_empty()
    if tried.is_empty() { browser.visit(tab, f"i/web/status/{work[0]}") }
    for id in work {
      control.check(run_)
      # An earlier answer in this batch can hold the post.
      continue if store.present(archive, id)
      tried = tried.add(id)
      match fetch(tab, archive, id) {
        Ok(answer) => {
          let {reply, thread} = answer
          failures = 0
          tally.fetched += 1
          if thread.found {
            tally.stored += store.save_page(archive, thread.own, thread.ancestors, reply.at)? + thread.ancestors.len()
          } else { tally.gone += 1 }
          store.mark(archive, id, if thread.found { "ok" } else { "unavailable" })
          control.progress(run_, "threads", tally.fetched, null, f"{tally.stored} posts found, {tally.gone} unavailable")
          browser.rest(tab, reply, 900)
        }
        Err(e) => {
          match e {
            control.RunError.Stopped {..} | control.RunError.Account {..} => return Err(e)
            else => ()
          }
          failures += 1
          tally.failed += 1
          store.mark(archive, id, "failed")
          control.note(run_, f"Context fetch failed for {id}: {e.message}")
          if failures == FAILURES {
            control.say(run_, "threads", "Context backfill paused after repeated X failures; re-running resumes where it left off.")
            return tally
          }
          control.pause(run_, 4000 * failures)
        }
      }
    }
  }
}
