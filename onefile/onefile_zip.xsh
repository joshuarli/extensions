##! ZIP assembly for Onefile archives.

## A ZIP entry's name and content.
export type File = {name: Str, data: Bytes}
type Encoded = {name: Bytes, data: Bytes, offset: Int, crc: Int, flags: Int}

pure word(value: Int) -> Result[Bytes, Error] { bytes.pack_le(value, 2) }
pure dword(value: Int) -> Result[Bytes, Error] { bytes.pack_le(value, 4) }

## Build a ZIP with uncompressed entries and absolute offsets.
export proc build(files: List[File], start: Int, captured_at: Int) -> Result[Bytes, Error] {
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
    entries += [Encoded(name: filename, data: file.data, offset:, crc:, flags: flag)]
    locals += [bytes.concat([dword(67324752)?, word(20)?, word(flag)?, word(0)?, word(clock)?, word(date)?, dword(crc)?, dword(file.data.len())?, dword(file.data.len())?, word(filename.len())?, word(0)?, filename, file.data])]
    offset += 30 + filename.len() + file.data.len()
    if offset > 4294967295 { fail "ZIP archive data exceeds the 32-bit offset range" }
  }
  let central_start = offset
  var central: List[Bytes] = []
  for entry in entries {
    central += [bytes.concat([dword(33639248)?, word(20)?, word(20)?, word(entry.flags)?, word(0)?, word(clock)?, word(date)?, dword(entry.crc)?, dword(entry.data.len())?, dword(entry.data.len())?, word(entry.name.len())?, word(0)?, word(0)?, word(0)?, word(0)?, dword(0)?, dword(entry.offset)?, entry.name])]
    offset += 46 + entry.name.len()
    if offset > 4294967295 { fail "ZIP central directory exceeds the 32-bit offset range" }
  }
  if offset + 22 > 4294967295 { fail "ZIP end record exceeds the 32-bit offset range" }
  let end = bytes.concat([dword(101010256)?, word(0)?, word(0)?, word(entries.len())?, word(entries.len())?, dword(offset - central_start)?, dword(central_start)?, word(0)?])
  bytes.concat([bytes.concat(locals), bytes.concat(central), end])
}
