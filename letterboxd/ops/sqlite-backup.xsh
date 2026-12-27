##! Copy a live SQLite archive into a new file through a consistent online snapshot.

proc backup(source: Path, destination: Path) -> Result[Unit, Error] {
  let staged = fp"{destination.display()}-new"
  let outcome = try {
    let _ = staged.remove()?
    let live = sqlite.open(source, mode: .ReadOnly)?
    let escaped = staged.display().replace("'", with: "''")
    let _ = live.execute(f"VACUUM INTO '{escaped}'")?
    let _ = live.close()?
    let copy = sqlite.open(staged, mode: .ReadOnly)?
    let check = copy.query("PRAGMA integrity_check")?.rows[0][0].require(Str)? ?? ""
    let _ = copy.close()?
    if check != "ok" { fail f"backup integrity check failed: {check}" }
    let _ = staged.rename(to: destination, overwrite: true)?
    Ok(())
  }
  match outcome {
    Ok(_) => Ok(())
    Err(error) => {
      let _ = staged.remove()
      Err(error)
    }
  }
}

cli main(source: Path, destination: Path) {
  match backup(source, destination) {
    Ok(_) => exit 0
    Err(error) => {
      eprint $error.message
      exit 1
    }
  }
}
