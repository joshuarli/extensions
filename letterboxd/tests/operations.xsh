use model
use operations

test release_index_urls_tie_pages_to_one_scan_token {
  let page2 = operations.films_by_earliest_release_index_url(2025, 2, "scan one")?
  assert page2 == "https://letterboxd.com/csi/films/films-browser-list/year/2025/by/release-earliest/page/2/?esiAllowFilters=true&scan=scan%20one", page2
  let page1 = operations.films_by_earliest_release_index_url(2025, 1, "scan one")?
  assert page1 == "https://letterboxd.com/csi/films/films-browser-list/year/2025/by/release-earliest/?esiAllowFilters=true&scan=scan%20one", page1
  let a = operations.films_by_earliest_release_index_url(2025, 2, "scan-a")?
  let b = operations.films_by_earliest_release_index_url(2025, 2, "scan-b")?
  assert a != b
  let empty = match operations.films_by_earliest_release_index_url(2025, 1, "  ") {
    Ok(_) => { fail "expected empty scan token error" }
    Err(error) => error.message
  }
  assert "Invalid empty release index scan token." in empty
  assert "Invalid release index page: 0" in (match operations.films_by_earliest_release_index_url(2025, 0, "x") {
    Ok(_) => { fail "expected invalid page" }
    Err(error) => error.message
  })
}

test release_year_urls_reject_out_of_range_years {
  assert operations.films_by_earliest_release_url(2025)? == "https://letterboxd.com/films/year/2025/by/release-earliest/"
  for year in [1869, 3001] {
    let message = match operations.films_by_earliest_release_url(year) {
      Ok(_) => { fail f"expected invalid year {year}" }
      Err(error) => error.message
    }
    assert message == f"Invalid release year: {year}", message
    let index_message = match operations.films_by_earliest_release_index_url(year, 1, "x") {
      Ok(_) => { fail f"expected invalid index year {year}" }
      Err(error) => error.message
    }
    assert index_message == f"Invalid release year: {year}", index_message
  }
}

test film_slugs_accept_ordinary_slugs_and_build_lowercase_urls {
  assert operations.is_film_slug("heathers-the-musical")
  assert operations.is_film_slug("heel-2025")
  assert operations.is_film_slug("the_good_boy-2025")
  assert operations.film_url_for_slug("Heathers-The-Musical")? == "https://letterboxd.com/film/heathers-the-musical/"
}

test film_slugs_reject_path_escapes {
  for slug in ["", "../films/year/2025", "a/b", "a b", "-leading", "trailing-", "a..b", "a?x=1"] {
    assert !operations.is_film_slug(slug), slug
    let message = match operations.film_url_for_slug(slug) {
      Ok(_) => { fail f"expected invalid slug {slug}" }
      Err(error) => error.message
    }
    assert "Invalid Letterboxd film slug:" in message, message
  }
  let long = "a".repeat(201)?
  assert !operations.is_film_slug(long)
}

test letterboxd_urls_resolve_relative_paths_and_refuse_other_origins {
  assert operations.letterboxd_url("/film/example/")? == "https://letterboxd.com/film/example/"
  assert operations.letterboxd_url("https://letterboxd.com/s/full-text/viewing:810476685/")? == "https://letterboxd.com/s/full-text/viewing:810476685/"
  let refused = match operations.letterboxd_url("https://example.com/film/x/") {
    Ok(_) => { fail "expected origin refusal" }
    Err(error) => error.message
  }
  assert refused == "Refusing to fetch outside https://letterboxd.com: https://example.com/film/x/", refused
  assert operations.absolute_letterboxd_url("/film/example/")? == "https://letterboxd.com/film/example/"
  assert operations.absolute_letterboxd_url("https://example.com/film/example/")? == null
  assert operations.absolute_letterboxd_url("")? == null
  assert operations.absolute_letterboxd_url(null)? == null
  assert operations.url_pathname("/actor/sophie-thatcher/")? == "/actor/sophie-thatcher/"
  assert operations.url_origin_of("https://letterboxd.com/film/x/")? == "https://letterboxd.com"
  assert operations.film_key("https://letterboxd.com/film/companion-2025/")? == "companion-2025"
  assert operations.film_url_for_slug("Companion-2025")? == "https://letterboxd.com/film/companion-2025/"
}

test artwork_urls_require_https_and_resolve_against_letterboxd {
  assert operations.artwork_url("https://a.ltrbxd.com/poster.jpg")? == "https://a.ltrbxd.com/poster.jpg"
  assert operations.artwork_url("/img/poster.jpg")? == "https://letterboxd.com/img/poster.jpg"
  assert operations.artwork_url(null)? == null
  assert operations.artwork_url("")? == null
  let insecure = match operations.artwork_url("http://a.ltrbxd.com/poster.jpg") {
    Ok(_) => { fail "expected non-HTTPS artwork refusal" }
    Err(error) => error.message
  }
  assert insecure == "Letterboxd returned a non-HTTPS artwork URL.", insecure
}

test scan_tokens_are_unique_uuid_shaped_tokens {
  let first = operations.new_scan_token()?
  let second = operations.new_scan_token()?
  assert first != second
  assert rx"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$".matches(first), first
}

test release_index_completeness_rejects_empty_and_truncated_nonfinal_pages {
  let short = model.ReleaseIndexPage(entries: [model.ReleaseIndexEntry(href: "https://letterboxd.com/film/example/", position: 1)], hasNext: true)
  assert "returned 1 films instead of 72 before the final page" in (match operations.assert_complete_release_index_page(short, 7) {
    Ok(_) => { fail "expected truncated rejection" }
    Err(error) => error.message
  })
  let empty = model.ReleaseIndexPage(entries: [], hasNext: false)
  assert "page 3 returned no films" in (match operations.assert_complete_release_index_page(empty, 3) {
    Ok(_) => { fail "expected empty rejection" }
    Err(error) => error.message
  })
  let final = model.ReleaseIndexPage(entries: [model.ReleaseIndexEntry(href: "https://letterboxd.com/film/example/", position: 1)], hasNext: false)
  assert operations.assert_complete_release_index_page(final, 2)? == ()
}

test watched_urls_validate_member_usernames {
  assert operations.watched_url("some-user")? == "https://letterboxd.com/some-user/films/"
  assert operations.watched_url("SomeUser")? == "https://letterboxd.com/someuser/films/"
  assert operations.watched_page_url("some-user", 2)? == "https://letterboxd.com/some-user/films/page/2/"
  assert operations.is_member_username("some-user")
  assert !operations.is_member_username("")
  assert !operations.is_member_username("../films")
  assert !operations.is_member_username("a b")
  assert !operations.is_member_username("-leading")
  let message = match operations.watched_url("a/b") {
    Ok(_) => { fail "expected invalid username" }
    Err(error) => error.message
  }
  assert "Invalid Letterboxd member username: a/b" in message, message
  let page_message = match operations.watched_page_url("some-user", 0) {
    Ok(_) => { fail "expected invalid page" }
    Err(error) => error.message
  }
  assert "Invalid release index page: 0" in page_message, page_message
}

test watched_csv_formats_half_star_ratings_and_quotes {
  let entries = [
    model.WatchedEntry(title: "The Good, the Bad and the Ugly", ratingHalves: 8, href: "https://letterboxd.com/film/the-good-the-bad-and-the-ugly/"),
    model.WatchedEntry(title: "By the Stream", ratingHalves: 7, href: "https://letterboxd.com/film/by-the-stream/"),
    model.WatchedEntry(title: "Living the Land", ratingHalves: 6, href: "https://letterboxd.com/film/living-the-land/"),
    model.WatchedEntry(title: "Half \"Star\" Film", ratingHalves: 1, href: "https://letterboxd.com/film/half-star/"),
    model.WatchedEntry(title: "Unrated", ratingHalves: null, href: "https://letterboxd.com/film/unrated/"),
  ]
  let expected = "title,rating\n\"The Good, the Bad and the Ugly\",4\nBy the Stream,3.5\nLiving the Land,3\n\"Half \"\"Star\"\" Film\",0.5\nUnrated,\n"
  assert operations.watched_csv(entries) == expected, operations.watched_csv(entries)
  assert operations.watched_csv([]) == "title,rating\n"
}
