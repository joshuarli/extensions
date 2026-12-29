##! Validate the account and token returned by the browser session.

## An authenticated browser session.
export type Session = {account_id: Str, token: Str}
## Authentication and session-shape failures.
export error Failure = SignedOut | MissingToken | ChangedAccount

## Decode session fields and enforce an expected account when one is known.
export pure admit(value: Any, expected: Str?) -> Result[Session, Error] {
  let account_id = json.get(value, ["user", "id"], null).require(Str) ?? ""
  if account_id == "" { return Err(Failure.SignedOut("ChatGPT session is signed out or has no account id.")) }
  let token = json.get(value, ["accessToken"], null).require(Str) ?? ""
  if token == "" { return Err(Failure.MissingToken("ChatGPT session response has no access token.")) }
  if expected != null and account_id != expected { return Err(Failure.ChangedAccount("The signed-in ChatGPT account changed.")) }
  Session(account_id:, token:)
}
