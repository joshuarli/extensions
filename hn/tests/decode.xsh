use client

test validates_public_items {
  let item = client.decode(json.decode("""{"id":7,"type":"story","title":"Example","score":4,"extra":1}""")?, 7)?
  assert item.id == 7 and item.kind != null
  assert item.fields["title"] == "Example" and item.fields["score"] == 4
  let tombstone = client.decode(json.decode("""{"id":8,"deleted":true}""")?, 8)?
  assert tombstone.deleted and tombstone.kind == null
  let integral_float = client.decode(json.decode("""{"id":7.0,"type":"story","time":1e3}""")?, 7)?
  assert integral_float.id == 7 and integral_float.fields["time"] == 1000
  for payload in ["null", """{"id":8,"type":"story"}""", """{"id":7}""", """{"id":7,"type":"story","kids":[0]}""", """{"id":7,"type":"comment","time":"bad"}""", """{"id":7,"type":"story","score":9007199254740992}""", """{"id":7,"type":"story","parent":null}""", """{"id":7,"type":"unknown"}"""] {
    assert client.decode(json.decode(payload)?, 7) is Err(_)
  }
}
