import { describe, expect, it, vi } from "vitest";
import { fetchResourceBytes } from "../../onefile-core/src/fetch-resource.ts";
import { ResourceFetchError } from "../../onefile-core/src/errors.ts";

function stubResponse(body: Uint8Array, contentType: string | null, ok = true, status = 200): Response {
  return {
    ok,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? contentType : null) },
    arrayBuffer: async () => body.buffer as ArrayBuffer,
  } as unknown as Response;
}

describe("fetchResourceBytes", () => {
  it("returns bytes with the content-type mime", async () => {
    const data = new Uint8Array([1, 2, 3]),
      fetcher = vi.fn(async () => stubResponse(data, "image/png; charset=binary"));
    const result = await fetchResourceBytes("https://example.com/a.png", fetcher as typeof fetch);
    expect(result).toEqual({ data, mime: "image/png" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("sniffs the mime from the url when the header is missing", async () => {
    const fetcher = vi.fn(async () => stubResponse(new Uint8Array([1]), null));
    const result = await fetchResourceBytes("https://example.com/a.woff2", fetcher as typeof fetch);
    expect(result.mime).toBe("font/woff2");
  });

  it("retries a failing status then reports bad-status", async () => {
    const fetcher = vi.fn(async () => stubResponse(new Uint8Array(0), "image/png", false, 404));
    await expect(fetchResourceBytes("https://example.com/a.png", fetcher as typeof fetch)).rejects.toThrowError(
      ResourceFetchError,
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("refuses oversized resources without retrying", async () => {
    const fetcher = vi.fn(async () => stubResponse(new Uint8Array(6_000_000), "image/png"));
    await expect(fetchResourceBytes("https://example.com/big.png", fetcher as typeof fetch)).rejects.toMatchObject({
      reason: "too-large",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("sniffs common extension mimes and lets the header win", async () => {
    for (const [file, mime] of [
      ["a.jpg", "image/jpeg"],
      ["a.svg", "image/svg+xml"],
      ["a.woff", "font/woff"],
      ["a.css", "text/css"],
      ["a.unknown", "application/octet-stream"],
    ] as const) {
      const fetcher = vi.fn(async () => stubResponse(new Uint8Array([1]), null));
      expect((await fetchResourceBytes(`https://example.com/${file}`, fetcher as typeof fetch)).mime).toBe(mime);
    }
    const headed = vi.fn(async () => stubResponse(new Uint8Array([1]), "text/html; charset=utf-8"));
    expect(
      (await fetchResourceBytes("https://example.com/a.png", headed as typeof fetch)).mime,
    ).toBe("text/html");
  });

  it("maps aborts to timeouts", async () => {
    const fetcher = vi.fn(async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    await expect(fetchResourceBytes("https://example.com/slow.png", fetcher as typeof fetch)).rejects.toMatchObject(
      { reason: "timeout" },
    );
  });

});

it("refuses an untrusted page's private resources before any fetch", async () => {
  const fetcher = vi.fn(async () => new Response("private data"));
  for (const address of [
    "http://127.1/a.png", "http://2130706433/a.png", "http://0x7f000001/a.png",
    "http://10.1.2.3/a.png", "http://172.31.1.2/a.png", "http://192.168.0.1/a.png",
    "http://169.254.169.254/a.png", "http://[::1]/a.png", "http://[::ffff:127.0.0.1]/a.png",
    "http://[fc00::1]/a.png", "http://[fdff::1]/a.png", "http://[fe80::1]/a.png", "http://[febf::1]/a.png",
    "http://[fec0::1]/a.png", "http://[::]/a.png", "http://[::127.0.0.1]/a.png",
    "http://[0:0:0:0:0:FFFF:192.168.1.3]/a.png", "http://[::ffff:169.254.169.254]/a.png",
    "http://0.0.0.0/a.png", "http://100.64.1.2/a.png", "http://localhost/a.png",
    "http://foo.localhost./a.png", "http://nas/a.png", "http://nas.local/a.png", "http://router.home.arpa/a.png",
  ]) {
    await expect(fetchResourceBytes(address, fetcher)).rejects.toMatchObject({ reason: "blocked" });
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it("validates every redirect before fetching it, without retrying a denial", async () => {
  const fetcher = vi.fn(async () => new Response(null, {
    status: 302, headers: { location: "http://127.0.0.1/a.png" },
  }));
  await expect(fetchResourceBytes("https://example.com/a.png", fetcher)).rejects.toMatchObject({ reason: "blocked" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("permits a local page's exact origin, but not another port or scheme", async () => {
  const fetcher = vi.fn(async () => new Response("image")),
    source = "http://127.0.0.1:8080/page";
  await expect(fetchResourceBytes("http://127.1:8080/a.png", fetcher, source)).resolves.toMatchObject({
    data: new TextEncoder().encode("image"),
  });
  for (const address of ["http://127.0.0.1:8081/a.png", "https://127.0.0.1:8080/a.png"]) {
    await expect(fetchResourceBytes(address, fetcher, source)).rejects.toMatchObject({ reason: "blocked" });
  }
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("permits public address literals and an exact same-origin single-label local page", async () => {
  const fetcher = vi.fn(async () => new Response("ordinary"));
  for (const address of [
    "http://192.0.2.1/a.png", "http://172.32.0.1/a.png", "http://[2001:db8::1]/a.png",
    "http://[::ffff:192.0.2.1]/a.png", "https://example.com/a.png",
  ]) {
    await expect(fetchResourceBytes(address, fetcher)).resolves.toMatchObject({ data: new TextEncoder().encode("ordinary") });
  }
  await expect(fetchResourceBytes("http://nas/a.png", fetcher, "http://nas/page")).resolves.toMatchObject({
    data: new TextEncoder().encode("ordinary"),
  });
  expect(fetcher).toHaveBeenCalledTimes(6);
});

it("follows readable public redirects, but refuses opaque browser redirects", async () => {
  const calls: string[] = [],
    fetcher: typeof fetch = async (input, init) => {
      expect(init?.redirect).toBe("manual");
      calls.push(String(input));
      if (String(input).endsWith("/a.png")) return new Response(null, { status: 307, headers: { location: "b.png" } });
      return new Response("public", { headers: { "content-type": "image/png" } });
    };
  expect(await fetchResourceBytes("https://example.com/a.png", fetcher)).toMatchObject({ data: new TextEncoder().encode("public") });
  expect(calls).toEqual(["https://example.com/a.png", "https://example.com/b.png"]);
  const opaque = vi.fn(async () => Object.defineProperty(new Response(null), "type", { value: "opaqueredirect" }));
  await expect(fetchResourceBytes("https://example.com/a.png", opaque)).rejects.toMatchObject({ reason: "blocked" });
  expect(opaque).toHaveBeenCalledTimes(1);
});

it("rejects an invalid redirect and bounds loops without retrying", async () => {
  for (const location of ["", "file:///etc/hosts", "http://[bad"]) {
    const fetcher = vi.fn(async () => new Response(null, { status: 301, headers: { location } }));
    await expect(fetchResourceBytes("https://example.com/a.png", fetcher)).rejects.toMatchObject({ reason: "blocked" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
  const cycle = vi.fn(async () => new Response(null, { status: 308, headers: { location: "/a.png" } }));
  await expect(fetchResourceBytes("https://example.com/a.png", cycle)).rejects.toMatchObject({ reason: "blocked" });
  expect(cycle).toHaveBeenCalledTimes(6);
});
