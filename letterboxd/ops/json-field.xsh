##! Print one dotted field from a JSON file, exiting 1 when it is absent.

cli main(file: Path, field: Str) {
  let outcome = try {
    var value: Any = json.read(file)?
    for key in field.split(".") {
      let record = value.require(Map[Any])?
      value = record.get(key)?
    }
    match value.require(Str) {
      Ok(text) => text
      Err(_) => match value.require(Int) {
        Ok(number) => f"{number}"
        Err(_) => match value.require(Float) {
          Ok(number) => f"{number}"
          Err(_) => match value.require(Bool) {
            Ok(flag) => if flag { "True" } else { "False" }
            Err(_) => "None"
          }
        }
      }
    }
  }
  match outcome {
    Ok(text) => {
      print $text
      exit 0
    }
    Err(_) => exit 1
  }
}
