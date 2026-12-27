##! One owned Shadowdriver tab per archive operation.

use profile

## Bounded response and rate limit headers.
export type Reply = {status: Int, remaining: Str?, reset: Str?, body: Str}

## Attach to a trusted local control endpoint.
export proc open(driver: Str, control: Str, path: Str, operation: Str) -> Result[ProcessHandle, Error] {
  let command = process.command_argv(driver, [driver, control, "https://x.com", "https://x.com/" + path, "/" + operation, "authorization,x-csrf-token"])
  process.spawn_duplex(command, 4h)
}

## Replay only a validated initial request in its original tab.
export proc fetch(tab: ProcessHandle, operation: Str, variables: Map[Str]) -> Result[Reply, Error] {
  let input = json.encode({operation, variables, user: profile.USER})?
  let script = r"""
    async ({url,headers}) => {
      const {operation,variables,user} = """ + input + ";\n" + r"""
      const u = new URL(url)
      if (location.origin !== "https://x.com" || u.origin !== location.origin ||
          !/^\/i\/api\/graphql\/[A-Za-z0-9_-]+\/[A-Za-z]+$/.test(u.pathname) ||
          !u.pathname.endsWith("/"+operation)) throw Error("wrong operation")
      const vars = JSON.parse(u.searchParams.get("variables"))
      if (operation !== "TweetDetail" && (vars.userId !== user || vars.cursor)) {
        throw Error("wrong profile")
      }
      Object.assign(vars,variables)
      u.searchParams.set("variables",JSON.stringify(vars))
      headers["x-twitter-active-user"]="yes"
      headers["x-twitter-auth-type"]="OAuth2Session"
      const res = await fetch(u,{headers,mode:"same-origin",redirect:"error",signal:AbortSignal.timeout(30000)})
      const reader = res.body.getReader(), decoder = new TextDecoder()
      let size = 0, body = ""
      for (;;) {
        const {done,value} = await reader.read()
        if (done) break
        size += value.length
        if (size > 8388608) { await reader.cancel(); throw Error("response too large") }
        body += decoder.decode(value,{stream:true})
      }
      return {status:res.status,reset:res.headers.get("x-rate-limit-reset"),remaining:res.headers.get("x-rate-limit-remaining"),body:body+decoder.decode()}
    }"""
  let data = bytes.from_text(json.encode(script)? + "\n")
  var offset = 0
  while offset < data.len() {
    let count = tab.write_stdin(data.slice(offset), timeout: 5s)?
    fail "short browser write" if count == 0
    offset += count
  }
  guard let line = tab.read_stdout_line(16777216, timeout: 70s)? else {
    let message = tab.read_stderr(256)?
    fail (message ?? b"browser closed").utf8()?
  }
  Ok(json.decode(line.utf8()?)?.require(Reply)?)
}
