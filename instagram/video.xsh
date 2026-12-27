##! Merge authenticated DASH video and audio tracks with ffmpeg.

use fsutil

## Merge two downloaded parts into an MP4.
export proc mux_video_audio(video_part: Path, audio_part: Path, output_path: Path) -> Result[Map[Any], Error] {
  let target = fp"{output_path}.mux.part"
  fsutil.remove_if_exists(target)?
  let argv = [
    "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
    "-i", video_part.display(), "-i", audio_part.display(),
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "copy", "-c:a", "aac", "-shortest",
    "-movflags", "+faststart", "-f", "mp4", target.display(),
  ]
  let run_result = process.capture(process.command_argv("ffmpeg", argv, timeout: 300s))
  var problem: Str? = null
  match run_result {
    Err(e) => { problem = e.message }
    Ok(found) => {
      if !found.status.ok or !(fsutil.exists(target)?) {
        let detail = found.stderr.decode_lossy().trim()
        let clipped = if detail.count_chars() > 300 { detail[..300] } else { detail }
        problem = if clipped != "" { clipped } else { "ffmpeg failed" }
      }
    }
  }
  if problem != null {
    fsutil.remove_if_exists(target)?
    let out: Map[Any] = {ok: false, error: problem}
    return out
  }
  match try { target.rename(to: output_path, overwrite: true)? } {
    Ok(_) => {
      let out: Map[Any] = {ok: true, error: null}
      out
    }
    Err(e) => {
      fsutil.remove_if_exists(target)?
      let detail = if e.message.count_chars() > 300 { e.message[..300] } else { e.message }
      let out: Map[Any] = {ok: false, error: detail}
      out
    }
  }
}
