##! Choose the command that handles a web address.

## A `dl` command name and its arguments.
export type Route = {name: Str, words: List[Str]}

## A profile handle from @handle, a bare handle or an x.com profile URL.
export pure x_handle(target: Str) -> Str? {
  let bare = rx"^@".replace(target, with: "")
  let path = if bare.starts_with("http") { rx"^https://x\.com(?:[/?#]|$)".replace(bare, with: "/") } else { "/" + bare }
  if !path.starts_with("/") { return null }
  let parts = path.split("?")[0].split("#")[0].split("/") |> where { . != "" }
  if parts.is_empty() or parts.len() > 2 or !rx"^[A-Za-z0-9_]{1,15}$".matches(parts[0]) { return null }
  if parts[0].lower() in ["i", "home", "explore", "search", "notifications", "messages", "bookmarks", "compose", "settings", "privacy", "tos", "login", "signup", "premium", "jobs", "communities", "lists", "verified-orgs", "about", "download"] { return null }
  if parts.len() == 1 or parts[1].lower() in ["with_replies", "reposts", "media", "articles", "likes", "highlights", "followers", "following", "affiliates"] { parts[0] } else { null }
}

pure site(host: Str) -> Str { rx"^(www|m|mobile)\.".replace(host, with: "") }

## Route an HTTP address; pages without a dedicated command are saved with Onefile.
export pure choose(input: Str, rest: List[Str]) -> Route? {
  let url = net.parse_url(input) ?? { |_| return null }
  return null when url.scheme not in ["http", "https"]
  let host = site(url.host ?? "")
  let parts = [part for part in url.path.split("/") if part != ""]
  let first = if parts.is_empty() { "" } else { parts[0] }
  if host in ["youtube.com", "youtu.be"] or host.ends_with(".youtube.com") {
    if "--transcript" in rest { return Route(name: "youtube", words: [input] + [word for word in rest if word != "--transcript"]) }
    return Route(name: "youtube", words: ["download", input] + rest)
  }
  if host in ["x.com", "twitter.com"] {
    let parts = [part for part in url.path.split("/") if part != ""]
    if parts.len() == 3 and parts[1].lower() == "status" and rx"^[0-9]{1,20}$".matches(parts[2]) {
      return Route(name: "x", words: ["post", input] + rest)
    }
    let handle = x_handle("https://x.com" + url.path)
    if handle != null { return Route(name: "x", words: ["download", handle] + rest) }
  }
  if host == "instagram.com" {
    for index, part in parts {
      if index < 2 and index + 1 < parts.len() and part in ["p", "reel", "reels", "tv"] {
        return Route(name: "ig", words: [f"https://www.instagram.com/{part}/{parts[index + 1]}/"] + rest)
      }
    }
    if parts.len() == 1 and rx"^[A-Za-z0-9._]{1,30}$".matches(first) and first not in ["explore", "direct", "accounts", "reels", "stories", "about", "legal"] {
      return Route(name: "ig", words: ["update", "@" + first] + rest)
    }
  }
  if host == "letterboxd.com" and first == "film" and parts.len() > 1 { return Route(name: "letterboxd", words: [input] + rest) }
  if host == "news.ycombinator.com" and first == "item" { return Route(name: "hn", words: [input] + rest) }
  if host in ["chatgpt.com", "chat.openai.com"] and (first == "c" or (first == "g" and "c" in parts)) { return Route(name: "chatgpt", words: [input] + rest) }
  Route(name: "onefile", words: [input] + rest)
}
