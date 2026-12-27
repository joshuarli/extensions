##! Letterboxd film page, full review and release index parsers.

use html
use model
use operations

type PanelSection = {heading: Str, body: html.Node}
type ReviewParse = {reviews: List[model.PopularReview], truncated: List[model.TruncatedReview]}
type Located = {
  details: html.Node?,
  genres_panel: html.Node?,
  crew_panel: html.Node?,
  releases_panel: html.Node?,
  cast_panel: html.Node?,
  backdrop: html.Node?,
  canonical: html.Node?,
  meta_title: html.Node?,
  meta_description: html.Node?,
  meta_image: html.Node?,
  imdb: html.Node?,
  tmdb: html.Node?,
  synopsis: html.Node?,
  ld_scripts: List[html.Node],
  sections: List[html.Node],
}

pure empty_located() -> Located {
  Located(
    details: null, genres_panel: null, crew_panel: null, releases_panel: null, cast_panel: null, backdrop: null,
    canonical: null, meta_title: null, meta_description: null, meta_image: null, imdb: null, tmdb: null, synopsis: null,
    ld_scripts: [], sections: [],
  )
}

pure scan_document(node: html.Node, found: Located) -> Located {
  match node {
    html.Text(_) => found
    html.Element(tag, _, children) => {
      var next = found
      let id = html.node_attr(node, "id")
      if id == "tab-panel-details" { next = {...next, details: node} }
      if id == "tab-panel-genres" { next = {...next, genres_panel: node} }
      if id == "tab-panel-crew" { next = {...next, crew_panel: node} }
      if id == "tab-panel-releases-by-date" { next = {...next, releases_panel: node} }
      if id == "tab-panel-cast" { next = {...next, cast_panel: node} }
      if id == "backdrop" { next = {...next, backdrop: node} }
      if tag == "link" and html.node_attr(node, "rel") == "canonical" { next = {...next, canonical: node} }
      if tag == "meta" {
        let property = html.node_attr(node, "property")
        if property == "og:title" { next = {...next, meta_title: node} }
        if property == "og:description" { next = {...next, meta_description: node} }
        if property == "og:image" { next = {...next, meta_image: node} }
      }
      if tag == "a" {
        let action = html.node_attr(node, "data-track-action")
        if action == "IMDb" { next = {...next, imdb: node} }
        if action == "TMDB" { next = {...next, tmdb: node} }
      }
      if html.has_classes(node, ["production-synopsis"]) { next = {...next, synopsis: node} }
      if tag == "script" and html.node_attr(node, "type") == "application/ld+json" {
        next = {...next, ld_scripts: next.ld_scripts + [node]}
      }
      if tag == "section" and "js-popular-reviews" in html.node_classes(node) {
        next = {...next, sections: next.sections + [node]}
      }
      for child in children { next = scan_document(child, next) }
      next
    }
  }
}

const FILM_CANONICAL = rx"^https://letterboxd\.com/film/[^/]+/$"
const DATE_TEXT = rx"^([0-9]{1,2}) ([A-Z][a-z]{2}) ([0-9]{4})$"
const ISO_DATE = rx"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const COMPACT_COUNT = rx"(?i)([\d,.]+)([KMB])\b"
const PLAIN_COUNT = rx"([\d,.]+)"
const DURATION = rx"^PT(?:([0-9]+)H)?(?:([0-9]+)M)?"
const CDATA_START = rx"^\s*/\*\s*<!\[CDATA\[\s*\*/\s*"
const CDATA_END = rx"\s*/\*\s*\]\]>\s*\*/\s*$"
const NO_BUCKET = rx"^No\s+"
const IMDB_ID = rx"(?:^|/)tt[0-9]+"
const TMDB_ID = rx"themoviedb\.org/(movie|tv)/([0-9]+)"

pure pad_start(text: Str, width: Int) -> Str {
  if text.byte_len() >= width { return text }
  ("0".repeat(width - text.byte_len()) ?? "") + text
}

pure object_record(value: Any) -> Map[Any]? {
  match value.require(Map[Any]) {
    Ok(record) => record
    Err(_) => null
  }
}

pure json_field(value: Any, key: Str) -> Any {
  let record = object_record(value)
  guard record != null else { return null }
  match record.get(key) {
    Ok(found) => found
    Err(_) => null
  }
}

pure string_property(value: Any, key: Str) -> Str? {
  let record = object_record(value)
  guard record != null else { return null }
  let prop = match record.get(key) {
    Ok(found) => found
    Err(_) => null
  }
  match prop.require(Str) {
    Ok(text) => if text.trim() != "" { text } else { null }
    Err(_) => null
  }
}

pure number_property(value: Any, key: Str) -> Any {
  let record = object_record(value)
  guard record != null else { return null }
  let prop = match record.get(key) {
    Ok(found) => found
    Err(_) => null
  }
  match prop.require(Int) {
    Ok(number) => number
    Err(_) => match prop.require(Float) {
      Ok(number) => number
      Err(_) => null
    }
  }
}

pure int_value(value: Any) -> Int? {
  match value.require(Int) {
    Ok(number) => number
    Err(_) => match value.require(Float) {
      Ok(number) => match number.round() {
        Ok(rounded) => if rounded.float() == number { rounded } else { null }
        Err(_) => null
      }
      Err(_) => null
    }
  }
}

pure integer_property(value: Any, key: Str) -> Int? {
  int_value(number_property(value, key))
}

pure values(value: Any) -> List[Any] {
  match value.require(List[Any]) {
    Ok(list) => list
    Err(_) => if value == null { [] } else { [value] }
  }
}

pure film_url_is_canonical(url: Str) -> Bool { FILM_CANONICAL.matches(url) }

proc parse_json_ld(scripts: List[html.Node]) -> Result[Map[Any], Error] {
  var records: List[Map[Any]] = []
  for script in scripts {
    let text = CDATA_END.replace(CDATA_START.replace(html.text_content(script), with: ""), with: "")
    continue if text.trim() == ""
    let parsed = json.decode(text)?
    var entries: List[Any] = []
    match parsed.require(List[Any]) {
      Ok(list) => entries = list
      Err(_) => {
        let record = object_record(parsed)
        if record != null {
          let graph = match record.get("@graph") {
            Ok(found) => found
            Err(_) => null
          }
          match graph.require(List[Any]) {
            Ok(list) => entries = list
            Err(_) => entries = [parsed]
          }
        } else {
          entries = [parsed]
        }
      }
    }
    for entry in entries {
      if let record = object_record(entry) { records += [record] }
    }
  }
  for record in records {
    let kind = match record.get("@type") {
      Ok(found) => found
      Err(_) => null
    }
    match kind.require(Str) {
      Ok(text) => if text == "Movie" { return record }
      Err(_) => {
        match kind.require(List[Any]) {
          Ok(list) => {
            for entry in list {
              if let Ok(text) = entry.require(Str) {
                if text == "Movie" { return record }
              }
            }
          }
          Err(_) => ()
        }
      }
    }
  }
  let empty: Map[Any] = {}
  empty
}

proc people_from_json_ld(source: Any) -> Result[List[model.LetterboxdLink], Error] {
  var links: List[model.LetterboxdLink] = []
  for entry in values(source) {
    var name: Str? = null
    if let Ok(text) = entry.require(Str) {
      name = text
    } else {
      name = string_property(entry, "name")
    }
    var url: Str? = null
    let record = object_record(entry)
    if record != null {
      let same_as = match record.get("sameAs") {
        Ok(found) => found
        Err(_) => null
      }
      if let Ok(text) = same_as.require(Str) {
        url = operations.absolute_letterboxd_url(text)?
      }
    }
    if name != null and url != null {
      links += [model.LetterboxdLink(name: name ?? "", url: url ?? "")]
    }
  }
  links
}

proc linked_name(anchor: html.Node) -> Result[model.LetterboxdLink?, Error] {
  let url = operations.absolute_letterboxd_url(html.node_attr(anchor, "href"))?
  let name = html.element_text(anchor)
  if url == null or name == "" { return null }
  model.LetterboxdLink(name:, url: url ?? "")
}

proc linked_names(section: html.Node?) -> Result[List[model.LetterboxdLink], Error] {
  guard section != null else { return [] }
  var links: List[model.LetterboxdLink] = []
  let found = section
  for anchor in html.find_all_tag_attr(found, "a", "href") {
    if let link = linked_name(anchor)? { links += [link] }
  }
  links
}

pure panel_sections(panel: html.Node?) -> List[PanelSection] {
  guard panel != null else { return [] }
  var sections: List[PanelSection] = []
  let found = panel
  let children = html.element_children(found)
  for index in range(children.len()) {
    let child = children[index]
    continue if html.node_tag(child) != "h3"
    let body_index = index + 1
    continue if body_index >= children.len()
    let body = children[body_index]
    continue if html.node_tag(body) == "h3"
    var heading_node = child
    if let full = html.find_classes(child, ["crewrole", "-full"]) {
      heading_node = full
    } else if let span = html.find_tag(child, "span") {
      heading_node = span
    }
    let heading = html.element_text(heading_node)
    continue if heading == ""
    sections += [PanelSection(heading:, body:)]
  }
  sections
}

pure detail_section(panel: html.Node?, names: List[Str]) -> html.Node? {
  let wanted = [name.lower() for name in names]
  for section in panel_sections(panel) {
    if section.heading.lower() in wanted { return section.body }
  }
  null
}

pure days_in_month(year: Int, month: Int) -> Int {
  if month in [1, 3, 5, 7, 8, 10, 12] { return 31 }
  if month in [4, 6, 9, 11] { return 30 }
  let leap = (year % 4 == 0 and year % 100 != 0) or year % 400 == 0
  if leap { 29 } else { 28 }
}

pure parse_date_text(value: Str) -> Str? {
  let found = DATE_TEXT.captures(value)
  return null if found.len() < 4
  var month = -1
  for index, name in MONTHS {
    if name == found[2] { month = index + 1 }
  }
  return null if month < 0
  let year = found[3].parse_int() ?? 0
  let day = found[1].parse_int() ?? 0
  return null if day < 1 or day > days_in_month(year, month)
  f"{pad_start(f"{year}", 4)}-{pad_start(f"{month}", 2)}-{pad_start(f"{day}", 2)}"
}

proc parse_releases(panel: html.Node?) -> Result[List[model.Release], Error] {
  guard panel != null else { return [] }
  var releases: List[model.Release] = []
  let found = panel
  let children = html.element_children(found)
  for index in range(children.len()) {
    let child = children[index]
    continue if !html.has_classes(child, ["release-table-title"])
    let kind = html.element_text(child)
    let table_index = index + 1
    continue if table_index >= children.len()
    let table = children[table_index]
    continue if !html.has_classes(table, ["release-table"])
    for item in html.element_children(table) {
      continue if !html.has_classes(item, ["listitem"])
      let date = parse_date_text(html.element_text(html.find_classes(item, ["date"])))
      continue if date == null
      var countries: List[model.ReleaseCountry] = []
      for country in html.find_all_classes(item, ["release-country"]) {
        let name = html.element_text(html.find_classes(country, ["name"]))
        continue if name == ""
        var certification: Str? = null
        if let badge = html.find_classes(country, ["release-certification-badge"]) {
          let label = html.element_text(html.find_classes(badge, ["label"]))
          certification = if label == "" { null } else { label }
        }
        let note_text = html.element_text(html.find_classes(country, ["release-note"]))
        let note = if note_text == "" { null } else { note_text }
        countries += [model.ReleaseCountry(name:, certification:, note:)]
      }
      releases += [model.Release(date: date ?? "", type: kind, countries:)]
    }
  }
  releases
}

proc parse_count(value: Str?) -> Result[Int?, Error] {
  guard value != null else { return null }
  let compact = value ?? ""
  let abbreviated = COMPACT_COUNT.captures(compact)
  var digits = ""
  var scale = 1
  if abbreviated.len() >= 3 {
    digits = abbreviated[1]
    let unit = abbreviated[2].upper()
    scale = if unit == "K" { 1000 } else if unit == "M" { 1000000 } else if unit == "B" { 1000000000 } else { 1 }
  } else {
    let plain = PLAIN_COUNT.captures(compact)
    return null if plain.len() < 2
    digits = plain[1]
  }
  let cleaned = digits.replace(",", with: "")
  var number: Float = 0.0
  if let Ok(parsed) = cleaned.parse_float() {
    number = parsed
  } else if let Ok(parsed) = cleaned.parse_int() {
    number = parsed.float()
  } else {
    return null
  }
  match (number * scale.float()).round() {
    Ok(rounded) => rounded
    Err(_) => null
  }
}

proc parse_statistics(source: Str?) -> Result[model.Statistics?, Error] {
  guard source != null else { return null }
  let document = html.parse_document(source ?? "")
  var watched: Int? = null
  var listed: Int? = null
  var liked: Int? = null
  if let node = html.find_classes(document, ["production-statistic", "-watches"]) {
    watched = parse_count(html.node_attr(node, "aria-label"))?
  }
  if let node = html.find_classes(document, ["production-statistic", "-lists"]) {
    listed = parse_count(html.node_attr(node, "aria-label"))?
  }
  if let node = html.find_classes(document, ["production-statistic", "-likes"]) {
    liked = parse_count(html.node_attr(node, "aria-label"))?
  }
  model.Statistics(watched:, listed:, liked:)
}

proc parse_distribution(source: Str?) -> Result[List[Int], Error] {
  guard source != null else { return [] }
  let document = html.parse_document(source ?? "")
  let histogram = html.find_classes(document, ["rating-histogram"])
  guard histogram != null else { return [] }
  var counts: List[Int] = []
  let container = histogram
  for bar in html.descendants(container) {
    if "barcolumn" not in html.node_classes(bar) { continue }
    let title = html.node_attr(bar, "title")
    continue if title == null
    if NO_BUCKET.matches(title ?? "") {
      counts += [0]
      continue
    }
    let count = parse_count(title)?
    fail "Letterboxd returned an unreadable rating histogram count." if count == null
    counts += [count ?? 0]
  }
  if counts.len() != 0 and counts.len() != 10 {
    fail f"Letterboxd returned {counts.len()} rating histogram buckets instead of 10."
  }
  counts
}

proc parse_duration_minutes(value: Any) -> Result[Int?, Error] {
  match value.require(Str) {
    Ok(text) => {
      let found = DURATION.captures(text)
      return null if found.len() < 3
      let hours = if found[1] == "" { 0 } else { found[1].parse_int() ?? 0 }
      let minutes = if found[2] == "" { 0 } else { found[2].parse_int() ?? 0 }
      Ok(hours * 60 + minutes)
    }
    Err(_) => Ok(null)
  }
}

pure parse_star_rating(label: Str?) -> Any {
  guard label != null else { return null }
  let text = label ?? ""
  var stars = 0
  for chr in text {
    if chr == "★" { stars += 1 }
  }
  if "½" in text { stars.float() + 0.5 } else { stars }
}

proc parse_reviews(sections: List[html.Node]) -> Result[ReviewParse, Error] {
  var articles: List[html.Node] = []
  for section in sections {
    for article in html.find_all_tag_class(section, "article", "production-viewing") {
      articles += [article]
    }
  }
  var reviews: List[model.PopularReview] = []
  var truncated: List[model.TruncatedReview] = []
  for index in range(articles.len()) {
    let article = articles[index]
    let viewing_id = html.node_attr(article, "data-viewing-id")
    let username = html.node_attr(article, "data-person")
    if viewing_id == null or username == null {
      fail "Letterboxd popular review is missing its viewing or author identifier."
    }
    let body = html.find_classes(article, ["js-review-body"])
    var body_text = ""
    if let element = body { body_text = html.prose_text(element) }
    let full_text_url = html.node_attr(body, "data-full-text-url")
    if body_text.trim_end().ends_with("…") and full_text_url != null {
      truncated += [model.TruncatedReview(viewingId: viewing_id ?? "", fullTextUrl: full_text_url ?? "")]
    }
    let comment_text = html.element_text(html.find_label_under_suffix(article, "#comments", "label"))
    let display = html.element_text(html.find_classes(article, ["displayname"]))
    let display_name = if display == "" { username ?? "" } else { display }
    var rating_label: Str? = null
    if let inline = html.find_classes(article, ["inline-rating"]) {
      if let svg = html.find_tag(inline, "svg") { rating_label = html.node_attr(svg, "aria-label") }
    }
    var body_html = ""
    if let element = body { body_html = html.inner_html(element).trim() }
    var like_count = 0
    let like_node = html.find_classes(article, ["like-link-target"])
    let like_text = html.node_attr(like_node, "data-count")
    if like_text != null { like_count = (like_text ?? "").parse_int() ?? 0 }
    reviews += [model.PopularReview(
      rank: index + 1,
      viewingId: viewing_id ?? "",
      authorUsername: username ?? "",
      authorDisplayName: display_name,
      rating: parse_star_rating(rating_label),
      bodyHtml: body_html,
      language: html.node_attr(body, "lang"),
      containsSpoilers: html.find_classes(article, ["js-spoiler-container"]) != null,
      likeCount: like_count,
      commentCount: parse_count(comment_text)? ?? 0,
    )]
  }
  ReviewParse(reviews:, truncated:)
}

proc image_from_json_ld(value: Any) -> Result[Str?, Error] {
  match value.require(Str) {
    Ok(text) => Ok(text)
    Err(_) => {
      for entry in values(value) {
        if let url = string_property(entry, "url") { return Ok(url) }
      }
      Ok(null)
    }
  }
}

proc parse_json_payload(json_text: Str) -> Result[Map[Any], Error] {
  let parsed = json.decode(json_text)?
  let record = object_record(parsed)
  if record == null { fail "Letterboxd film JSON did not contain an object." }
  record
}

## Parse a Letterboxd film page, JSON payload, statistics and histogram.
export proc parse_film_page(input: model.FilmPageInput) -> Result[model.ParsedFilmPage, Error] {
  let document = html.parse_document(input.html)
  let located = scan_document(document, empty_located())
  let canonical_href = html.node_attr(located.canonical, "href")
  let json_ld = parse_json_ld(located.ld_scripts)?
  let json_map = parse_json_payload(input.jsonText)?
  var canonical_source: Str? = canonical_href
  if canonical_source == null { canonical_source = string_property(json_ld, "url") }
  if canonical_source == null {
    match json_map.get("url") {
      Ok(found) => {
        if let Ok(text) = found.require(Str) { canonical_source = text }
      }
      Err(_) => ()
    }
  }
  let canonical = operations.absolute_letterboxd_url(canonical_source)?
  if canonical == null or !film_url_is_canonical(canonical ?? "") {
    fail "Letterboxd film page has no valid canonical film URL."
  }
  let canonical_url = canonical ?? ""
  let slug = operations.film_key(canonical_url)?
  let details = located.details
  let genres_panel = located.genres_panel
  let crew_panel = located.crew_panel
  var crew: List[model.CrewCredit] = []
  for section in panel_sections(crew_panel) {
    let people = linked_names(section.body)?
    if people.len() > 0 { crew += [model.CrewCredit(role: section.heading, people:)] }
  }
  var has_director = false
  for credit in crew {
    if credit.role == "Director" or credit.role == "Directors" {
      if credit.people.len() > 0 { has_director = true }
    }
  }
  if !has_director {
    let json_ld_directors = people_from_json_ld(json_field(json_ld, "director"))?
    if json_ld_directors.len() > 0 {
      crew = [model.CrewCredit(role: "Director", people: json_ld_directors)] + crew
    }
  }
  let studios = linked_names(detail_section(details, ["Studio", "Studios"]))?
  let countries = linked_names(detail_section(details, ["Country", "Countries"]))?
  let primary_languages = linked_names(detail_section(details, ["Language", "Primary Language"]))?
  let spoken_languages = linked_names(detail_section(details, ["Spoken Languages", "Spoken Language"]))?
  let alternative_section = detail_section(details, ["Alternative Titles", "Alternative Title"])
  var alternative_node = alternative_section
  if let section = alternative_section {
    if let paragraph = html.find_tag(section, "p") { alternative_node = paragraph }
  }
  let alternative_text = html.element_text(alternative_node)
  let alternative_titles = if alternative_text == "" { [] } else { [title.trim() for title in alternative_text.split(",") if title.trim() != ""] }
  let genres_section = detail_section(genres_panel, ["Genres", "Genre"])
  let themes_section = detail_section(genres_panel, ["Themes", "Theme"])
  let genre_links = linked_names(genres_section)?
  let theme_links = linked_names(themes_section)?
  let genres = [link.name for link in genre_links if "/films/genre/" in link.url]
  let themes = [link.name for link in theme_links if "/films/theme/" in link.url or "/films/mini-theme/" in link.url]
  var cast: List[model.CastMember] = []
  if let cast_panel = located.cast_panel {
    if let cast_list = html.find_classes(cast_panel, ["cast-list"]) {
      for child in html.element_children(cast_list) {
        continue if html.node_tag(child) != "a" or html.node_attr(child, "href") == null
        let person = linked_name(child)?
        continue if person == null
        let character = html.compact_whitespace(html.node_attr(child, "title") ?? "")
        cast += [model.CastMember(
          name: (person ?? model.LetterboxdLink(name: "", url: "")).name,
          url: (person ?? model.LetterboxdLink(name: "", url: "")).url,
          character: if character == "" { null } else { character },
        )]
      }
    }
  }
  let releases = parse_releases(located.releases_panel)?
  var release_dates: List[Str] = [release.date for release in releases]
  var schema_date: Str? = string_property(json_ld, "dateCreated")
  if schema_date == null { schema_date = string_property(json_ld, "datePublished") }
  if let raw_date = schema_date {
    if ISO_DATE.matches(raw_date) { release_dates += [raw_date] }
  }
  var release_date: Str? = null
  for date in release_dates {
    if release_date == null {
      release_date = date
    } else {
      let current = release_date
      if date < current { release_date = date }
    }
  }
  let imdb_href = html.node_attr(located.imdb, "href")
  var imdb: Str? = null
  if imdb_href != null {
    let found = IMDB_ID.find(imdb_href ?? "")
    if found.len() > 0 {
      let text = found[0].text
      imdb = if text.starts_with("/") { text.byte_slice(1, text.byte_len() - 1) } else { text }
    }
  }
  let tmdb_href = html.node_attr(located.tmdb, "href")
  var tmdb: Int? = null
  var tmdb_type: Str? = null
  if tmdb_href != null {
    let found = TMDB_ID.captures(tmdb_href ?? "")
    if found.len() >= 3 {
      tmdb = found[2].parse_int() ?? null
      tmdb_type = if found[1] == "tv" { "tv" } else { "movie" }
    }
  }
  let aggregate = object_record(json_field(json_ld, "aggregateRating"))
  let backdrop_node = located.backdrop
  let reviews = parse_reviews(located.sections)?
  var title: Str? = string_property(json_ld, "name")
  if title == null { title = string_property(json_map, "name") }
  if title == null { title = html.node_attr(located.meta_title, "content") }
  fail f"Letterboxd film page has no movie title: {canonical_url}" if title == null
  let letterboxd_id = integer_property(json_map, "id")
  fail f"Letterboxd film page has no numeric film id: {canonical_url}" if letterboxd_id == null
  var schema_year: Int? = null
  if let raw_date = schema_date {
    let year_text = raw_date.byte_slice(0, 4)
    schema_year = year_text.parse_int() ?? null
  }
  var year: Int? = integer_property(json_map, "releaseYear")
  if year == null { year = schema_year }
  let json_runtime = integer_property(json_map, "runTime")
  let duration_runtime = parse_duration_minutes(json_field(json_ld, "duration"))?
  var runtime: Int? = json_runtime
  if runtime == null { runtime = duration_runtime }
  let original_title = string_property(json_map, "originalName")
  var synopsis: Str? = string_property(json_ld, "description")
  if synopsis == null { synopsis = html.node_attr(located.meta_description, "content") }
  var tagline: Str? = null
  if let synopsis_block = located.synopsis {
    if let line = html.find_classes(synopsis_block, ["tagline"]) {
      let text = html.element_text(line)
      tagline = if text == "" { null } else { text }
    }
  }
  let json_genres = json_field(json_ld, "genre")
  var fallback_genres: List[Str] = []
  for entry in values(json_genres) {
    if let Ok(text) = entry.require(Str) { fallback_genres += [text] }
  }
  let final_genres = if genres.len() > 0 { genres } else { fallback_genres }
  let json_studios = [person.name for person in people_from_json_ld(json_field(json_ld, "productionCompany"))?]
  let final_studios = if studios.len() > 0 { [studio.name for studio in studios] } else { json_studios }
  let final_countries = [country.name for country in countries]
  let primary_language: Str? = if primary_languages.len() > 0 { primary_languages[0].name } else { null }
  let spoken_language_names = [language.name for language in spoken_languages]
  var poster_source: Str? = image_from_json_ld(json_field(json_ld, "image"))?
  if poster_source == null { poster_source = html.node_attr(located.meta_image, "content") }
  let poster_url = operations.artwork_url(poster_source)?
  let backdrop_url = operations.artwork_url(html.node_attr(backdrop_node, "data-backdrop"))?
  let ratings: model.Ratings? = if aggregate == null and input.histogramHtml == null { null } else {
    model.Ratings(
      value: number_property(aggregate, "ratingValue"),
      count: integer_property(aggregate, "ratingCount"),
      reviewCount: integer_property(aggregate, "reviewCount"),
      distribution: parse_distribution(input.histogramHtml)?,
    )
  }
  let statistics = parse_statistics(input.statsHtml)?
  let film = model.FilmMetadata(
    capturedAt: input.capturedAt,
    ids: model.FilmIds(letterboxd: letterboxd_id ?? 0, slug:, imdb: imdb, tmdb: tmdb, tmdbType: tmdb_type),
    title: title ?? "",
    originalTitle: original_title,
    year:,
    tagline:,
    synopsis:,
    runtimeMinutes: runtime,
    releaseDate: release_date,
    genres: final_genres,
    themes:,
    studios: final_studios,
    countries: final_countries,
    primaryLanguage: primary_language,
    spokenLanguages: spoken_language_names,
    alternativeTitles: alternative_titles,
    cast:,
    crew:,
    releases:,
    artwork: model.Artwork(posterUrl: poster_url, backdropUrl: backdrop_url),
    ratings:,
    statistics:,
    popularReviews: reviews.reviews,
  )
  model.ParsedFilmPage(film:, truncatedReviews: reviews.truncated)
}

## Extract a full review body from the public full-text fragment.
export proc parse_full_review_text(markup: Str) -> Result[model.FullReview, Error] {
  let document = html.parse_document("<div id=\"review-body\">" + markup + "</div>")
  if let body = html.find_by_id(document, "review-body") {
    fail "Letterboxd full review text was empty." if html.prose_text(body) == ""
    return model.FullReview(bodyHtml: html.inner_html(body).trim())
  }
  fail "Letterboxd full review text was empty."
}

## Reject a truncated nonfinal release index page.
export proc assert_complete_release_index_page(page: model.ReleaseIndexPage, page_number: Int) -> Result[Unit, Error] {
  fail f"Letterboxd release index page {page_number} returned no films." if page.entries.len() == 0
  if page.hasNext and page.entries.len() != 72 {
    fail f"Letterboxd release index page {page_number} returned {page.entries.len()} films instead of 72 before the final page."
  }
  Ok(())
}

## Parse one release index CSI fragment.
export proc parse_release_index_page(markup: Str) -> Result[model.ReleaseIndexPage, Error] {
  let document = html.parse_document(markup)
  var entries: List[model.ReleaseIndexEntry] = []
  let matches = html.find_all_attr_prefix_present(document, "data-item-link", "/film/")
  for index in range(matches.len()) {
    let href = html.node_attr(matches[index], "data-item-link")
    let url = operations.absolute_letterboxd_url(href)?
    if url != null { entries += [model.ReleaseIndexEntry(href: url ?? "", position: index + 1)] }
  }
  var has_next = false
  for node in html.descendants(document) {
    if html.node_tag(node) == "li" and "paginate-next" in html.node_classes(node) {
      if html.find_tag(node, "a") != null { has_next = true }
    }
    if html.node_tag(node) == "a" and "next" in html.node_classes(node) { has_next = true }
  }
  model.ReleaseIndexPage(entries:, hasNext: has_next)
}
