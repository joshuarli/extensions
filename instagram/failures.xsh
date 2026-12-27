##! Typed failures shared by the Instagram archiver.

## A request or archive failure. Only the kinds in parks are masked by job parking.
export error Failure = Auth(message: Str, operation: Str) | RateLimit(message: Str, operation: Str, retry_after_ms: Int) | Checkpoint(message: Str, operation: Str) | Warning(message: Str, operation: Str) | Unrecognized(message: Str, operation: Str) | Transport(message: Str, operation: Str) | Shape(message: Str, operation: Str) | Stopped(message: Str, operation: Str) | AccountMismatch(message: Str, expected: Str, actual: Str) | MediaTooLarge(message: Str, bytes: Int) | MediaUnavailable(message: Str, shortcode: Str)

## The job reason and operation of one typed request failure.
export type FailureInfo = {kind: Str, operation: Str}

## Classify a typed request failure for parking and rethrow checks.
export pure failure_info(error: Error) -> FailureInfo? {
  match error {
    Failure.Auth {operation, ..} => FailureInfo(kind: "auth", operation: operation)
    Failure.RateLimit {operation, ..} => FailureInfo(kind: "rate_limit", operation: operation)
    Failure.Checkpoint {operation, ..} => FailureInfo(kind: "checkpoint", operation: operation)
    Failure.Warning {operation, ..} => FailureInfo(kind: "warning", operation: operation)
    Failure.Unrecognized {operation, ..} => FailureInfo(kind: "unrecognized", operation: operation)
    Failure.Transport {operation, ..} => FailureInfo(kind: "transport", operation: operation)
    Failure.Shape {operation, ..} => FailureInfo(kind: "shape", operation: operation)
    Failure.AccountMismatch {..} => FailureInfo(kind: "auth", operation: "session")
    else => null
  }
}
