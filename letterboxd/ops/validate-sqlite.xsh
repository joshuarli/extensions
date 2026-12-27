##! Validate a SQLite snapshot file and print its film count.

proc validate(database: Path) -> Result[Int, Error] {
  let is_file = match database.is_file() {
    Ok(found) => found
    Err(_) => false
  }
  let size = match database.metadata() {
    Ok(meta) => meta.size
    Err(_) => 0
  }
  if !is_file or size == 0 { fail "file is missing or empty" }
  let db = sqlite.open(database, mode: .ReadOnly)?
  let check = db.query("PRAGMA integrity_check")?.rows[0][0].require(Str)? ?? ""
  if check != "ok" {
    let _ = db.close()
    fail f"integrity_check failed: {check}"
  }
  let tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table'")?.rows
  var has_films = false
  for row in tables {
    match row[0].require(Str) {
      Ok(name) => if name == "films" { has_films = true }
      Err(_) => ()
    }
  }
  if !has_films {
    let _ = db.close()
    fail "snapshot is missing the films table"
  }
  let count = db.query("SELECT COUNT(*) FROM films")?.rows[0][0].require(Int)? ?? 0
  let _ = db.close()
  Ok(count)
}

cli main(database: Path) {
  match validate(database) {
    Ok(count) => {
      print $count
      exit 0
    }
    Err(error) => {
      eprint $error.message
      exit 1
    }
  }
}
