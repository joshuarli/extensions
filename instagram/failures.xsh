##! Typed failures shared by the Instagram archiver.

## A request or archive failure. Only the kinds in parks are masked by job parking.
export error Failure = Auth(message: Str, operation: Str) | RateLimit(message: Str, operation: Str, retry_after_ms: Int) | Checkpoint(message: Str, operation: Str) | Warning(message: Str, operation: Str) | Unrecognized(message: Str, operation: Str) | Transport(message: Str, operation: Str) | Shape(message: Str, operation: Str) | Stopped(message: Str, operation: Str) | AccountMismatch(message: Str, expected: Str, actual: Str) | MediaTooLarge(message: Str, bytes: Int) | MediaUnavailable(message: Str, shortcode: Str)

## The failure kind string used by job.json and parking decisions.
export pure kind(error: Failure) -> Str {
  match error {
    Failure.Auth {..} => "auth"
    Failure.RateLimit {..} => "rate_limit"
    Failure.Checkpoint {..} => "checkpoint"
    Failure.Warning {..} => "warning"
    Failure.Unrecognized {..} => "unrecognized"
    Failure.Transport {..} => "transport"
    Failure.Shape {..} => "shape"
    Failure.Stopped {..} => "stopped"
    Failure.AccountMismatch {..} => "auth"
    Failure.MediaTooLarge {..} => "transport"
    Failure.MediaUnavailable {..} => "shape"
  }
}

## Whether this failure parks the whole job.
export pure parks(error: Failure) -> Bool {
  kind(error) in ["auth", "rate_limit", "checkpoint", "warning", "unrecognized"]
}

## The operation name attached to a failure.
export pure operation(error: Failure) -> Str {
  match error {
    Failure.Auth {operation, ..} => operation
    Failure.RateLimit {operation, ..} => operation
    Failure.Checkpoint {operation, ..} => operation
    Failure.Warning {operation, ..} => operation
    Failure.Unrecognized {operation, ..} => operation
    Failure.Transport {operation, ..} => operation
    Failure.Shape {operation, ..} => operation
    Failure.Stopped {operation, ..} => operation
    Failure.AccountMismatch {..} => "session"
    Failure.MediaTooLarge {..} => "media.download"
    Failure.MediaUnavailable {..} => "media.download"
  }
}
