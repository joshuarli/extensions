##! ZIP assembly for Onefile archives.

use onefile_archive

type Encoded = {name: Bytes, size: Int, packed: Int, method: Int, offset: Int, crc: Int, flags: Int}

proc pack(file: onefile_archive.File) -> Result[Bytes, Error] {
  let mime = file.mime.split(";")[0].trim().lower()
  if file.data.len() == 0 or mime not in ["text/html", "text/css", "text/javascript", "application/javascript", "module", "application/json", "text/plain", "text/xml", "application/xml", "image/svg+xml", "text/x-component"] {
    return file.data
  }
  tempdir dir {
    let source = dir / "source"
    let destination = dir / "compressed"
    source.write(file.data)?
    compression.transform(source:, destination:, format: "deflate-raw")?
    let compressed = destination.read_bytes()?
    if compressed.len() < file.data.len() { return compressed }
  }
  file.data
}

pure word(value: Int) -> Result[Bytes, Error] { bytes.pack_le(value, 2) }
pure dword(value: Int) -> Result[Bytes, Error] { bytes.pack_le(value, 4) }

## Build a ZIP with absolute offsets.
export proc build(files: List[onefile_archive.File], start: Int, captured_at: Int) -> Result[Bytes, Error] {
  if start < 0 or start > 4294967295 { fail "ZIP archive start offset exceeds the 32-bit range" }
  if files.len() > 65535 { fail "ZIP archives hold at most 65535 entries" }
  let calendar = time.to_calendar_ms(captured_at, utc: false)?
  let clock = (calendar.hour * 2048) + (calendar.minute * 32) + (calendar.second / 2)
  let date = (((calendar.year - 1980) * 512) + (calendar.month * 32) + calendar.day).word_and(65535)
  var offset = start
  var entries: List[Encoded] = []
  var locals: List[Bytes] = []
  for file in files {
    let filename = bytes.from_text(file.name)
    if filename.len() > 65535 { fail f"ZIP entry name is too long: {file.name}" }
    if file.data.len() > 4294967295 { fail f"ZIP entry {file.name} exceeds the 32-bit size range" }
    let flag = if filename.len() != file.name.count_chars() { 2048 } else { 0 }
    let crc = hash.crc32(file.data)
    let data = pack(file)?
    let method = if data.len() < file.data.len() { 8 } else { 0 }
    entries += [Encoded(name: filename, size: file.data.len(), packed: data.len(), method:, offset:, crc:, flags: flag)]
    locals += [bytes.concat([dword(67324752)?, word(20)?, word(flag)?, word(method)?, word(clock)?, word(date)?, dword(crc)?, dword(data.len())?, dword(file.data.len())?, word(filename.len())?, word(0)?, filename, data])]
    offset += 30 + filename.len() + data.len()
    if offset > 4294967295 { fail "ZIP archive data exceeds the 32-bit offset range" }
  }
  let central_start = offset
  var central: List[Bytes] = []
  for entry in entries {
    central += [bytes.concat([dword(33639248)?, word(20)?, word(20)?, word(entry.flags)?, word(entry.method)?, word(clock)?, word(date)?, dword(entry.crc)?, dword(entry.packed)?, dword(entry.size)?, word(entry.name.len())?, word(0)?, word(0)?, word(0)?, word(0)?, dword(0)?, dword(entry.offset)?, entry.name])]
    offset += 46 + entry.name.len()
    if offset > 4294967295 { fail "ZIP central directory exceeds the 32-bit offset range" }
  }
  if offset + 22 > 4294967295 { fail "ZIP end record exceeds the 32-bit offset range" }
  let end = bytes.concat([dword(101010256)?, word(0)?, word(0)?, word(entries.len())?, word(entries.len())?, dword(offset - central_start)?, dword(central_start)?, word(0)?])
  bytes.concat([bytes.concat(locals), bytes.concat(central), end])
}
