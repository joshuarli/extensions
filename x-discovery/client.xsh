##! User lookup and follow helpers over the native browser tab.

use browser
use model

## The account id from a UserByScreenName response, when present.
export pure lookup_user_id(data: Any) -> Str? {
  let id = model.text(data, ["data", "user", "result", "rest_id"])
  if let value = id {
    if value != "" { return value }
  }
  null
}

## Whether the lookup reports the viewer already follows the account.
export pure following_from_lookup(data: Any) -> Bool? {
  match json.get(data, ["data", "user", "result", "relationship_perspectives", "following"], null).require(Bool) {
    Ok(found) => found
    Err(_) => null
  }
}

pure bool_at(data: Any, path: List[Any]) -> Bool? {
  match json.get(data, path, null).require(Bool) {
    Ok(found) => found
    Err(_) => null
  }
}

## Whether a follow mutation response reports following.
export pure following_from_mutation(data: Any) -> Bool? {
  if let value = bool_at(data, ["data", "user", "following"]) { return value }
  if let value = bool_at(data, ["data", "user", "relationship_perspectives", "following"]) { return value }
  if let value = bool_at(data, ["data", "following"]) { return value }
  bool_at(data, ["following"])
}

## The outcome of one follow request.
export type FollowResult = {userId: Str, followed: Bool, verified: Bool?, status: Int}

## Follow one account and report what the response proves.
export proc follow_account(tab: browser.Tab, user_id: Str) -> Result[FollowResult, Error] {
  if rx"^\d+$".matches(user_id) == false { fail "Invalid X user id." }
  let raw = browser.follow(tab, user_id)?
  if raw.status in [401, 403] { fail f"X rejected the session while following (HTTP {raw.status}). Sign in again." }
  if raw.status == 429 { fail "X rate limited the follow request. Try again later." }
  if raw.status < 200 or raw.status >= 300 { fail f"X follow request failed (HTTP {raw.status})." }
  let body = json.decode(raw.body) ?? null
  FollowResult(userId: user_id, followed: true, verified: following_from_mutation(body), status: raw.status)
}
