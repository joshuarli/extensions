##! Typed failures shared by the Instagram archiver.

## A request or archive failure. Only the kinds in parks are masked by job parking.
export error Failure = Auth(message: Str, operation: Str) | RateLimit(message: Str, operation: Str, retry_after_ms: Int) | Checkpoint(message: Str, operation: Str) | Warning(message: Str, operation: Str) | Unrecognized(message: Str, operation: Str) | Transport(message: Str, operation: Str) | Shape(message: Str, operation: Str) | Stopped(message: Str, operation: Str) | AccountMismatch(message: Str, expected: Str, actual: Str) | MediaTooLarge(message: Str, bytes: Int) | MediaUnavailable(message: Str, shortcode: Str)
