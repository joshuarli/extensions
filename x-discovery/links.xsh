##! Associate project resource links with their originating posts.

use records
use collation
use fsutil

type Candidate = {url: Str, display: Str, association: records.Association}
type Pair = {rank: Str, encoded: Str}

pure allowed(host: Str, hosts: List[Str]) -> Bool {
  for entry in hosts {
    return true if host == entry or host.ends_with("." + entry)
  }
  false
}

## Process entity links first, preserving the first spelling of each URL.
export pure extract(post: records.Post, hosts: List[Str]) -> Result[List[records.Resource], Error] {
  var inputs = [Candidate(url: link.url, display: link.display_url, association: records.Entity) for link in post.urls]
  for token in rx"""https?://[^\s<>"']+""".find(post.full_text) {
    inputs += [Candidate(url: token.text, display: token.text, association: records.Text)]
  }
  var seen: Map[Bool] = {}
  let resources: List[records.Resource] = collect {
    for input in inputs {
      let parsed = net.parse_url(input.url)
      continue when parsed is Err(_)
      let url = parsed?
      continue when url.scheme not in ["http", "https"]
      let host = rx"^www\.".replace(url.host ?? "", with: "")
      continue when !allowed(host, hosts)
      let pairs = [Pair(rank: collation.key(param.name)?, encoded: fsutil.encode_uri_component(param.name) + "=" + fsutil.encode_uri_component(param.value)) for param in url.params]
      let sorted = pairs |> sort-by { .rank } |> map { .encoded } |> collect
      let fragment = url.fragment ?? ""
      # The existing key includes both the separator and the browser hash's leading '#'.
      let key = (url.origin ?? "") + url.path + "?" + sorted.join("&") + (if fragment == "" { "" } else { "##" + fragment })
      continue when key in seen
      seen[key] = true
      yield records.Resource(url: url.href, host:, dedupe_key: key, source_tweet_id: post.tweet_id, association: input.association, display_url: input.display)
    }
  }
  resources
}

## Check at most three project links. Keep each request on an admitted resource host.
export proc check(resources: List[records.Resource], hosts: List[Str]) -> Result[List[Map[Any]], Error] {
  let checks: List[Map[Any]] = collect {
    for resource in resources |> take(3) {
      var address = resource.url
      var status: Int? = null
      let deadline = time.now() + 8000
      for hop in range(21) {
        let url = net.parse_url(address)?
        break when url.scheme not in ["http", "https"] or url.username != "" or url.password != ""
        break when !allowed(rx"^www\.".replace(url.host ?? "", with: ""), hosts)
        let left = deadline - time.now()
        break when left <= 0
        let reply = net.request({method: "HEAD", url: url.href, timeout: time.millis(left), redirects: 0, redirect_limit: "return", fail_status: false})
        break when reply is Err(_)
        let response = reply?
        if response.status not in [301, 302, 303, 307, 308] {
          status = response.status
          break
        }
        let locations = [header.value for header in response.headers if header.name.lower() == "location"]
        break when locations.len() != 1
        let next = net.parse_url(locations[0], address)
        break when next is Err(_)
        address = next?.href
      }
      let at = time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%SZ", utc: true)?
      yield {dedupe_key: resource.dedupe_key, status, accessible: status != null and status < 400, checked_at: at}
    }
  }
  checks
}
