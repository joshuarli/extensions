##! Write an immutable generation manifest in Python's sorted indent-2 JSON form.

cli main(destination: Path, generation: Str, payload: Str, sha256: Str, size: Str, films: Str, archive_sha256: Str) {
  let text = "{\n"
    + f"  \"archive_sha256\": \"{archive_sha256}\",\n"
    + f"  \"films\": {films},\n"
    + f"  \"generation\": \"{generation}\",\n"
    + f"  \"payload\": \"{payload}\",\n"
    + f"  \"published_at\": \"{generation}\",\n"
    + f"  \"sha256\": \"{sha256}\",\n"
    + f"  \"size\": {size}\n"
    + "}\n"
  destination.write_atomic(text)?
}
