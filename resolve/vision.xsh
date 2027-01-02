##! Ask a free vision model to locate a challenge target in a screenshot.

## A point in CSS viewport pixels.
export type Point = {x: Int, y: Int}

## All candidate items the model found, best first.
export type Candidates = {points: List[Point]}

## The vision backend.
export type Backend = {omp: Str, model: Str}

## Default backend: the free stencil model through omp.
export proc default_backend() -> Result[Backend, Error> {
  let named = e"RESOLVE_OMP" ?? "omp"
  let model = e"RESOLVE_MODEL" ?? "slow"
  if named == "" { fail "RESOLVE_OMP is empty." }
  if model == "" { fail "RESOLVE_MODEL is empty." }
  Backend(omp: named, model:)
}

const POINTS_SCHEMA = "{\"type\":\"object\",\"properties\":{\"points\":{\"type\":\"array\",\"items\":{\"type\":\"object\",\"properties\":{\"x\":{\"type\":\"number\"},\"y\":{\"type\":\"number\"}},\"required\":[\"x\",\"y\"],\"additionalProperties\":false}}},\"required\":[\"points\"],\"additionalProperties\":false}\n"
const POINT_SCHEMA = "{\"type\":\"object\",\"properties\":{\"x\":{\"type\":\"number\"},\"y\":{\"type\":\"number\"}},\"required\":[\"x\",\"y\"],\"additionalProperties\":false}\n"

# A JSON number as a Float, whether it decoded as Int or Float.
pure number(value: Any) -> Result[Float, Error> {
  match value.require(Float) {
    Ok(found) => Ok(found)
    Err(_) => match value.require(Int) {
      Ok(found) => Ok(found.float())
      Err(_) => Ok(0.0)
    }
  }
}

# Ask the model one question about one image, with an output schema.
# Retries once: the free model occasionally refuses an image it cannot
# attach, and a fresh attempt usually succeeds.
proc ask_once(backend: Backend, png: Bytes, schema: Str, prompt: Str) -> Result[Map[Any], Error> {
  tempdir stage {
    let image = stage / "frame.png"
    image.write(png)?
    let schema_file = stage / "schema.json"
    schema_file.write(schema)?
    let argv = [
      backend.omp, "-p", "--no-rules", "--no-skills", "--thinking", "high",
      "--model", backend.model,
      "--output-schema", schema_file.display(),
      prompt.replace("{image}", with: image.display()),
    ]
    let done = process.capture(process.command_argv(backend.omp, argv, timeout: 60s))?
    if !done.status.ok {
      fail f"The vision model failed: {done.stderr.decode_lossy().trim()}"
    }
    let parsed = json.decode(done.stdout.decode_lossy())?
    parsed.require(Map[Any])?
  }
}

# Ask the model one question about one image, with an output schema.
# Retries once: the free model occasionally refuses an image it cannot
# attach, and a fresh attempt usually succeeds.
proc ask(backend: Backend, png: Bytes, schema: Str, prompt: Str) -> Result[Map[Any], Error> {
  match ask_once(backend, png, schema, prompt) {
    Ok(value) => Ok(value)
    Err(_) => {
      time.sleep(2s)
      ask_once(backend, png, schema, prompt)
    }
  }
}

## Stage the screenshot and schema in one tempdir, ask the model, and
## return the candidate points in CSS viewport pixels, best first. The
## image is a device-scale crop of the challenge frame at (`offset_x`,
## `offset_y`) in the viewport; the model answers in crop pixel space,
## so each point is divided by `scale` (device pixels per CSS pixel)
## and offset back into viewport coordinates.
export proc locate(backend: Backend, png: Bytes, width: Int, height: Int, scale: Float, offset_x: Int, offset_y: Int, tried: List[Point] = []) -> Result[Candidates, Error> {
  var exclusion = ""
  if !tried.is_empty() {
    var parts: List[Str] = []
    for point in tried { parts += [f"({point.x}, {point.y})"] }
    exclusion = f" Already tried (do not return these): {parts.join(", ")}. "
  }
  let record = ask(backend, png, POINTS_SCHEMA, f"Look at {{image}}. The prompt is at the top, with a reference object beside it. Name the reference object, then return only the grid item(s) that match the prompt (for 'fit inside', only an item small enough to fit inside the reference object qualifies — a tureen is a serving bowl, so only a small vessel or food item fits; appliances and furniture do not). Give centers as x, y in this {width}x{height} image (this image is {scale} device pixels per CSS pixel, so divide the pixel position you see by {scale}).{exclusion} Return an empty list if nothing qualifies.")?
  let raw = json.get(record, ["points"], []).require(List[Any])?
  var points: List[Point] = []
  for item in raw {
    let entry = item.require(Map[Any])?
    let x = number(json.get(entry, ["x"], 0))? / scale + offset_x.float()
    let y = number(json.get(entry, ["y"], 0))? / scale + offset_y.float()
    if x > 0.0 and y > 0.0 { points += [Point(x: x.round() ?? 0, y: y.round() ?? 0)] }
  }
  Candidates(points:)
}

## Whether the challenge prompt asks about a moving animal and an island
## never visited (a memory challenge), read from the crop.
export proc is_memory_challenge(backend: Backend, png: Bytes) -> Result[Bool, Error> {
  let record = ask(backend, png, POINT_SCHEMA, "Look at {image}. Is this a memory challenge asking which island the moving animal never visited? Answer with x: 1 if yes, x: 0 if no (y: 0).")?
  Ok((number(json.get(record, ["x"], 0.0))? > 0.5))
}

## All island centers in the frame, in crop pixel space.
export proc islands(backend: Backend, png: Bytes) -> Result[List[Point], Error> {
  let record = ask(backend, png, POINTS_SCHEMA, "Look at {image}. List every island (sandy platform) in the water, as x, y pixel coordinates in this image.")?
  let raw = json.get(record, ["points"], []).require(List[Any])?
  var out: List[Point] = []
  for item in raw {
    let entry = item.require(Map[Any])?
    let x = number(json.get(entry, ["x"], 0.0))?
    let y = number(json.get(entry, ["y"], 0.0))?
    if x > 0.0 and y > 0.0 { out += [Point(x: x.round() ?? 0, y: y.round() ?? 0)] }
  }
  out
}

## Where the moving animal sits in one frame, in crop pixel space.
## Returns null when no animal is visible.
export proc animal_at(backend: Backend, png: Bytes) -> Result[Point?, Error> {
  let record = ask(backend, png, POINT_SCHEMA, "Look at {image}. If an animal (cat, bird, or other creature) is visible, give the center of the animal as x, y pixel coordinates in this image.")?
  let x = number(json.get(record, ["x"], 0.0))?
  let y = number(json.get(record, ["y"], 0.0))?
  if x <= 0.0 or y <= 0.0 { return null }
  Ok(Point(x: x.round() ?? 0, y: y.round() ?? 0))
}
