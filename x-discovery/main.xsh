use report

proc start(argv: List[Str]) -> Result[Int, Error] {
  if argv == ["--version"] or argv == ["-v"] {
    io.write_stdout("x-discovery-cli 0.2.0\n")
    return 0
  }
  if argv.len() == 3 and argv[0] == "report" and argv[1] == "--out" {
    let rendered = report.render(fp"{argv[2]}")?
    io.write_stdout(rendered)
    return 0
  }
  eprint "Unsupported discovery command or options."
  2
}

match start(args) {
  Ok(code) => exit code
  Err(error) => {
    eprint f"x discover failed: {error.message}"
    exit 1
  }
}
