##! Release-index scans, batched pending films and slug crawl loops.

use client
use control
use model
use operations
use store

type Unseen = {href: Str, known: Str?}

## Create the in-memory crawl accumulator.
export proc new_state() -> Result[SqliteDb, Error] {
  let state = sqlite.memory()?
  let _ = state.execute("CREATE TABLE pending (id INTEGER PRIMARY KEY AUTOINCREMENT, film TEXT NOT NULL)")?
  let _ = state.execute("CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL)")?
  let _ = state.execute("INSERT INTO counters VALUES ('added', 0), ('rotate', 0)")?
  Ok(state)
}

proc counter(state: SqliteDb, name: Str) -> Result[Int, Error] {
  let rows = state.query("SELECT value FROM counters WHERE name = ?", [name])?.rows
  if rows.is_empty() { return 0 }
  rows[0][0].require(Int)
}

proc set_counter(state: SqliteDb, name: Str, value: Int) -> Result[Unit, Error] {
  let _ = state.execute("INSERT INTO counters VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value", [name, value])?
  Ok(())
}

## How many films the crawl has added.
export proc added_count(state: SqliteDb) -> Result[Int, Error] { counter(state, "added") }

## Whether the film rotation budget was reached.
export proc rotated(state: SqliteDb) -> Result[Bool, Error] { (counter(state, "rotate")? ?? 0) != 0 }

## Save and clear the pending films in one transaction.
export proc flush_pending(archive: store.Store, state: SqliteDb) -> Result[Unit, Error] {
  let rows = state.query("SELECT id, film FROM pending ORDER BY id")?.rows
  if rows.is_empty() { return Ok(()) }
  var films: List[model.FilmMetadata] = []
  for row in rows {
    let text = row[1].require(Str)?
    films += [json.decode(text)?.require(model.FilmMetadata)?]
  }
  store.save_films(archive, films)?
  let _ = state.execute("DELETE FROM pending")?
  Ok(())
}

## Append one film to the pending batch and flush or rotate at the configured thresholds.
export proc handle_film(archive: store.Store, state: SqliteDb, film: model.FilmMetadata, write_batch: Int, rotation: Int) -> Result[Bool, Error] {
  let _ = state.execute("INSERT INTO pending (film) VALUES (?)", [json.encode(film)?])?
  let added = (counter(state, "added")? ?? 0) + 1
  set_counter(state, "added", added)?
  if added % write_batch == 0 { flush_pending(archive, state)? }
  if added >= rotation { set_counter(state, "rotate", 1)? }
  rotated(state)
}

proc failure(message: Str) -> Error { error.failure(message) }

proc film_failure(result: model.FilmPageResult) -> Error {
  let message = result.error ?? f"Letterboxd failed to read {result.url}"
  failure(message)
}

proc index_failure(result: model.IndexPageResult) -> Error {
  let message = result.error ?? f"Letterboxd failed to read {result.url}"
  failure(message)
}

proc film_from_result(result: model.FilmPageResult) -> Result[model.FilmMetadata, Error] {
  if let film = result.film { return Ok(film) }
  fail f"Letterboxd returned no film record for {result.url}"
}

proc page_from_result(result: model.IndexPageResult) -> Result[model.ReleaseIndexPage, Error] {
  if let page = result.page { return Ok(page) }
  fail f"Letterboxd returned no release index record for {result.url}"
}

## Scan one release year's earliest-release index, yielding films into the crawl accumulator.
export proc scan_year(
  session: client.Client,
  archive: store.Store,
  state: SqliteDb,
  year: Int,
  month_start: Str?,
  after_month: Str?,
  resume: model.ScanPosition?,
  save_resume: Bool,
  write_batch: Int,
  rotation: Int,
) -> Result[Unit, Error] {
  let run_ = session.run_
  let concurrency = session.timing.film_concurrency
  var visited: Set[Str] = set.empty()
  var matched = 0
  var finished_month = false
  var scan_ended = false
  var next_page = if resume != null { (resume ?? model.ScanPosition(lastPage: 1, lastHref: "")).lastPage } else { 1 }
  var resume_validated = resume == null
  let scan_token = operations.new_scan_token()?
  while !finished_month and !scan_ended {
    control.check(run_)?
    var batch_pages: List[Int] = []
    for offset in range(concurrency) { batch_pages += [next_page + offset] }
    var index_urls: List[Str] = []
    for page_number in batch_pages {
      index_urls += [operations.films_by_earliest_release_index_url(year, page_number, scan_token)?]
    }
    let page_results = client.read_index_pages(session, index_urls)?
    next_page += batch_pages.len()
    var batch_error: Error? = null
    for result_index in range(page_results.len()) {
      break when scan_ended or finished_month
      let page_number = batch_pages[result_index]
      let result = page_results[result_index]
      if result.kind != "ok" {
        if batch_error == null { batch_error = index_failure(result) }
        continue
      }
      let listing = match page_from_result(result) {
        Ok(found) => found
        Err(error) => {
          if batch_error == null { batch_error = error }
          continue
        }
      }
      if listing.entries.is_empty() {
        scan_ended = true
        break
      }
      operations.assert_complete_release_index_page(listing, page_number)?
      if !resume_validated {
        resume_validated = true
        let last_entry = listing.entries[listing.entries.len() - 1]
        let last_href = operations.letterboxd_url(last_entry.href)?
        let expected = if let saved = resume { saved.lastHref } else { "" }
        if last_href != expected {
          control.status_line("Release index alignment changed since the last scan; restarting page scan from the beginning.")?
          next_page = 1
          scan_ended = false
          break
        }
      }
      var unseen: List[Unseen] = []
      for entry in listing.entries {
        let href = operations.letterboxd_url(entry.href)?
        continue if href in visited
        visited = visited.add(href)
        unseen += [Unseen(href:, known: store.known_release_date_by_href(archive, href)?)]
      }
      var chunk_start = 0
      while chunk_start < unseen.len() and !finished_month {
        let chunk_end = if chunk_start + concurrency < unseen.len() { chunk_start + concurrency } else { unseen.len() }
        var chunk: List[Unseen] = []
        for index in range(chunk_start, chunk_end) { chunk += [unseen[index]] }
        var fetch_urls: List[Str] = []
        var fetch_positions: List[Int] = []
        for index in range(chunk.len()) {
          if chunk[index].known == null {
            fetch_urls += [chunk[index].href]
            fetch_positions += [index]
          }
        }
        var chunk_results: List[model.FilmPageResult?] = []
        for _item in chunk { chunk_results += [null] }
        if !fetch_urls.is_empty() {
          for href in fetch_urls { control.status_line(f"Reading {href}")? }
          let captured_at = control.now()?
          let films = client.read_films(session, fetch_urls, captured_at)?
          for index in range(films.len()) {
            if index < fetch_positions.len() { chunk_results[fetch_positions[index]] = films[index] }
          }
        }
        var chunk_error: Error? = null
        var stopped_for_rotation = false
        for index in range(chunk.len()) {
          let item = chunk[index]
          var release_date: Str? = null
          if item.known != null {
            release_date = item.known
          } else {
            let result = chunk_results[index]
            if result == null {
              if chunk_error == null { chunk_error = failure(f"Letterboxd returned no film result for {item.href}") }
              continue
            }
            let found = result ?? model.FilmPageResult(url: item.href, kind: "error", film: null, error: null, challengeUrl: null, notes: [])
            if found.kind != "ok" {
              if chunk_error == null { chunk_error = film_failure(found) }
              continue
            }
            let film = match film_from_result(found) {
              Ok(value) => value
              Err(error) => {
                if chunk_error == null { chunk_error = error }
                continue
              }
            }
            release_date = film.releaseDate
            if after_month != null and release_date != null and (release_date ?? "") >= (after_month ?? "") {
              finished_month = true
              break
            }
            if month_start == null or (release_date != null and (release_date ?? "") >= (month_start ?? "")) {
              matched += 1
              if handle_film(archive, state, film, write_batch, rotation)? {
                stopped_for_rotation = true
                break
              }
            }
            continue
          }
          if after_month != null and release_date != null and (release_date ?? "") >= (after_month ?? "") {
            finished_month = true
            break
          }
          if month_start == null or (release_date != null and (release_date ?? "") >= (month_start ?? "")) {
            matched += 1
          }
        }
        if let error = chunk_error { return Err(error) }
        if stopped_for_rotation { return Ok(()) }
        chunk_start += concurrency
      }
      var read = 0
      for item in unseen { if item.known == null { read += 1 } }
      let known = unseen.len() - read
      control.status_line(f"Scanned {year} release index page {page_number}: {read} new, {known} known, {listing.entries.len()} entries")?
      let last_entry = listing.entries[listing.entries.len() - 1]
      flush_pending(archive, state)?
      if save_resume and batch_error == null {
        store.save_scan_position(archive, year, page_number, operations.letterboxd_url(last_entry.href)?)?
      }
      if !listing.hasNext { scan_ended = true }
    }
    if let error = batch_error { return Err(error) }
  }
  if month_start != null and visited.len() == 0 {
    fail f"Letterboxd's release-date page returned no films for {year}."
  }
  if month_start != null and matched == 0 {
    fail f"Letterboxd returned no films with earliest release dates in {month_start ?? ""}."
  }
  Ok(())
}

## Fetch films by slug, skipping slugs already archived.
export proc crawl_slugs(
  session: client.Client,
  archive: store.Store,
  state: SqliteDb,
  slugs: List[Str],
  write_batch: Int,
  rotation: Int,
) -> Result[Unit, Error] {
  let concurrency = session.timing.film_concurrency
  var index = 0
  while index < slugs.len() {
    control.check(session.run_)?
    let href = operations.film_url_for_slug(slugs[index])?
    index += 1
    if store.known_release_date_by_href(archive, href)? != null {
      control.status_line(f"Skipping already archived {href}")?
      continue
    }
    var urls: List[Str] = [href]
    while urls.len() < concurrency and index < slugs.len() {
      control.check(session.run_)?
      let next_href = operations.film_url_for_slug(slugs[index])?
      index += 1
      if store.known_release_date_by_href(archive, next_href)? != null {
        control.status_line(f"Skipping already archived {next_href}")?
        continue
      }
      urls += [next_href]
    }
    for target in urls { control.status_line(f"Reading {target}")? }
    let captured_at = control.now()?
    let results = client.read_films(session, urls, captured_at)?
    var first_error: Error? = null
    for result in results {
      if result.kind != "ok" {
        if first_error == null { first_error = film_failure(result) }
        continue
      }
      match film_from_result(result) {
        Ok(film) => {
          if handle_film(archive, state, film, write_batch, rotation)? { return Ok(()) }
        }
        Err(error) => if first_error == null { first_error = error }
      }
    }
    if let error = first_error { return Err(error) }
  }
  Ok(())
}
