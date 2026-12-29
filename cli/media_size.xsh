##! Size limits shared by the ChatGPT and X collection commands.

## Default per-file cap.
export const DEFAULT_SIZE = "16MB"

## Integer bytes or a binary unit suffix, within the host safe integer range.
export pure parse(text: Str) -> Result[Int, Error] {
  let parts = rx"^([0-9]+)(b|k|kb|m|mb|g|gb)?$".captures(text.lower())
  if parts.is_empty() {
    fail f"--max-media-size must be a non-negative integer with an optional B/KB/MB/GB suffix, got \"{text}\"."
  }
  let units: Map[Int] = {"": 1, b: 1, k: 1024, kb: 1024, m: 1048576, mb: 1048576, g: 1073741824, gb: 1073741824}
  let factor = units[parts[2]]
  let amount = parts[1].parse_int() ?? -1
  if amount < 0 or amount > 9007199254740991 / factor { fail f"--max-media-size is too large, got \"{text}\"." }
  amount * factor
}
