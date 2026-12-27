##! Print the film count in an archive database, or -1 when it cannot be read.

cli main(database: Path) {
  let count = match sqlite.open(database, mode: .ReadOnly) {
    Ok(db) => {
      let result = match db.query("SELECT count(*) AS n FROM films") {
        Ok(found) => {
          if found.rows.is_empty() { -1 } else { match found.rows[0][0].require(Int) { Ok(value) => value, Err(_) => -1 } }
        }
        Err(_) => -1
      }
      let _ = db.close()
      result
    }
    Err(_) => -1
  }
  print $count
}
