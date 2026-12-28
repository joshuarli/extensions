use session

test session_rejects_missing_fields_and_changed_accounts {
  assert session.admit({}, null) is Err(session.Failure.SignedOut {..})
  assert session.admit({user: {id: "account"}}, null) is Err(session.Failure.MissingToken {..})
  let signed_in = {user: {id: "account"}, accessToken: "token"}
  assert session.admit(signed_in, "other") is Err(session.Failure.ChangedAccount {..})
  assert session.admit(signed_in, "account")? == session.Session(account_id: "account", token: "token")
}
