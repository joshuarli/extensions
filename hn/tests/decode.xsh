use client

test validates_public_items {
  let item = client.decode(json.decode("""{"id":7,"type":"story","extra":1}""")?, 7)?
  assert item.id == 7 and item.kind != null
  let tombstone = client.decode(json.decode("""{"id":8,"deleted":true}""")?, 8)?
  assert tombstone.deleted and tombstone.kind == null
  for payload in ["null", """{"id":8,"type":"story"}""", """{"id":7}""", """{"id":7,"type":"story","kids":[0]}""", """{"id":7,"type":"comment","time":"bad"}"""] {
    assert client.decode(json.decode(payload)?, 7) is Err(_)
  }
}
