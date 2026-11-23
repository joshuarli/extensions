import { chromium, type Browser, type CDPSession, type Page, type Request, type Response, type Route } from "playwright";
import { AcquisitionFailure, assertSafeResponse } from "./parser.ts";
import { SafetyGate, permitsRequest } from "./safety.ts";
import { RequestScheduler } from "./pacing.ts";

const allowedHost = /(?:^|\.)(?:instagram\.com|cdninstagram\.com|fbcdn\.net)$/i;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class InstagramBrowser {
  readonly #browser: Browser;
  readonly #page: Page;
  readonly #cdp: CDPSession;
  readonly #safety = new SafetyGate();
  readonly #scheduler = new RequestScheduler(this.#safety);
  #query: { docId: string; variables: Record<string, unknown> } | null = null;
  #capturingMedia = false;
  #closingRequests = false;
  #mediaUrls: string[] = [];

  private constructor(browser: Browser, page: Page, cdp: CDPSession) {
    this.#browser = browser;
    this.#page = page;
    this.#cdp = cdp;
  }

  static async open(cdpUrl: string, artifactsDir: string): Promise<InstagramBrowser> {
    const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 10_000, noDefaults: true, artifactsDir });
    try {
      const context = browser.contexts()[0];
      if (!context) throw new AcquisitionFailure("browser has no context");
      const page = await context.newPage();
      try {
        const cdp = await context.newCDPSession(page);
        const session = new InstagramBrowser(browser, page, cdp);
        await cdp.send("Network.enable", { maxResourceBufferSize: 100_000_000, maxTotalBufferSize: 200_000_000 });
        await cdp.send("Network.setBypassServiceWorker", { bypass: true });
        await page.route("**/*", (route) => session.#route(route));
        page.on("response", (response) => session.#observe(response));
        return session;
      } catch (error) {
        await page.close();
        throw error;
      }
    } catch (error) {
      await browser.close();
      throw error;
    }
  }

  #stop(reason: string): void {
    this.#safety.stop(reason);
  }

  check(): void {
    this.#safety.check();
  }

  guard<T>(operation: Promise<T>): Promise<T> {
    return this.#safety.guard(operation);
  }

  stop(reason: string): void { this.#stop(reason); }

  #validate(response: { status: number; url: string; text: string }): void {
    try { assertSafeResponse(response); }
    catch (error) {
      if (error instanceof AcquisitionFailure) this.#stop(error.message);
      throw error;
    }
  }

  #observe(response: Response): void {
    const status = response.status();
    const url = response.url();
    const location = response.headers()["location"] ?? "";
    this.#safety.observe(status, url, location);
    if (this.#capturingMedia && status < 400 && /\.mp4(?:\?|$)/i.test(url) && this.#mediaUrls.length < 512) this.#mediaUrls.push(url);
  }

  async #route(route: Route): Promise<void> {
    const request = route.request();
    if (this.#closingRequests) { await route.abort(); return; }
    let url: URL;
    try { url = new URL(request.url()); } catch { await route.abort(); return; }
    if (!allowedHost.test(url.hostname) || ["image", "font", "stylesheet"].includes(request.resourceType()) || (request.resourceType() === "media" && !this.#capturingMedia)) {
      await route.abort();
      return;
    }
    const form = new URLSearchParams(request.method() === "POST" ? request.postData() ?? "" : "");
    const name = form.get("fb_api_req_friendly_name") ?? "";
    if (!permitsRequest(request.method(), url.pathname, name)) {
      await route.abort();
      return;
    }
    if (request.method() === "POST") {
      if (name === "PolarisProfilePostsQuery") {
        const docId = form.get("doc_id");
        const raw = form.get("variables");
        try {
          const variables: unknown = JSON.parse(raw ?? "");
          if (docId && variables && typeof variables === "object" && !Array.isArray(variables)) this.#query = { docId, variables: variables as Record<string, unknown> };
        } catch { this.#stop("unrecognized profile query"); }
      }
    }
    let continued = false;
    try {
      await this.#scheduler.run(async () => {
        const finished = this.#waitRequest(request);
        await route.continue();
        continued = true;
        await finished;
        this.check();
        const response = await request.response();
        if (response && response.status() === 200 && /(?:^|\.)instagram\.com$/i.test(url.hostname)) {
          const type = response.headers()["content-type"] ?? "";
          if (/json/i.test(type) || (request.resourceType() === "document" && /html/i.test(type))) {
            let text = await response.text();
            if (text.length > 8_000_000) throw new AcquisitionFailure("Instagram response is too large");
            if (/html/i.test(type)) text = text.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ").replace(/<[^>]*>/g, " ");
            this.#validate({ status: response.status(), url: response.url(), text });
          }
        }
      });
    } catch (error) {
      if (error instanceof AcquisitionFailure) this.#stop(error.message);
      this.#stop("browser request failed");
      if (!continued) await route.abort().catch(() => {});
    }
  }

  #waitRequest(request: Request): Promise<void> {
    return new Promise((resolve) => {
      const done = (candidate: Request) => {
        if (candidate !== request) return;
        clearTimeout(timer);
        this.#page.off("requestfinished", done);
        this.#page.off("requestfailed", done);
        resolve();
      };
      const timer = setTimeout(() => { this.#stop("browser request timed out"); done(request); }, 30_000);
      this.#page.on("requestfinished", done);
      this.#page.on("requestfailed", done);
    });
  }

  async navigate(path: string): Promise<void> {
    this.check();
    this.#query = null;
    try { await this.#safety.guard(this.#page.goto(`https://www.instagram.com${path}`, { waitUntil: "domcontentloaded", timeout: 600_000 })); }
    catch { this.check(); throw new AcquisitionFailure("Instagram page did not load"); }
    await this.verifyPage();
    const actual = new URL(this.#page.url());
    const expected = path.replace(/\/$/, "");
    const actualPath = actual.pathname.replace(/\/$/, "");
    const reelPath = expected.startsWith("/p/") ? expected.replace(/^\/p\//, "/reel/") : "";
    const matches = reelPath ? actualPath === expected || actualPath === reelPath : actualPath.toLowerCase() === expected.toLowerCase();
    if (actual.hostname !== "www.instagram.com" || !matches) throw new AcquisitionFailure("unrecognized Instagram navigation");
  }

  async verifyPage(): Promise<void> {
    this.check();
    const state = await this.#safety.guard(this.#page.evaluate(() => ({ url: location.href, text: document.body?.innerText ?? "" })));
    this.#validate({ status: 200, ...state });
    this.check();
  }

  async profileQuery(username: string, after: string | null): Promise<unknown> {
    await this.verifyPage();
    const deadline = performance.now() + 600_000;
    while (!this.#query && performance.now() < deadline) { this.check(); await pause(250); }
    if (!this.#query) throw new AcquisitionFailure("profile query was not observed");
    const { docId, variables } = this.#query;
    const result = await this.#safety.guard(this.#page.evaluate(async ({ docId, variables, username, after }) => {
      const modules = (globalThis as unknown as { require: (name: string) => { token?: string } }).require;
      const dtsg = modules("DTSGInitData")?.token;
      const lsd = modules("LSD")?.token;
      const csrf = (document.cookie.match(/(?:^|; )csrftoken=([^;]*)/) ?? [])[1];
      if (!dtsg || !lsd || !csrf) return { status: 0, url: location.href, text: "" };
      const vars: Record<string, unknown> = { ...variables, username, after };
      delete vars["before"];
      if (!after) delete vars["after"];
      const body = new URLSearchParams({ doc_id: docId, variables: JSON.stringify(vars), fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "PolarisProfilePostsQuery", server_timestamps: "true", fb_dtsg: dtsg, lsd });
      const response = await fetch("/api/graphql", { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-CSRFToken": csrf, "X-FB-Friendly-Name": "PolarisProfilePostsQuery", "X-FB-LSD": lsd, "X-IG-App-ID": "936619743392459", "X-ASBD-ID": "359341" }, body, redirect: "follow" });
      return { status: response.status, url: response.url, text: await response.text() };
    }, { docId, variables, username, after }));
    this.check();
    this.#validate(result);
    try { return JSON.parse(result.text) as unknown; } catch { throw new AcquisitionFailure("unrecognized profile response"); }
  }

  async mediaInfo(id: string): Promise<unknown> {
    await this.verifyPage();
    const result = await this.#safety.guard(this.#page.evaluate(async (id) => {
      const csrf = (document.cookie.match(/(?:^|; )csrftoken=([^;]*)/) ?? [])[1];
      if (!csrf) return { status: 0, url: location.href, text: "" };
      const response = await fetch(`/api/v1/media/${id}/info/`, { credentials: "include", headers: { "X-CSRFToken": csrf, "X-IG-App-ID": "936619743392459", "X-ASBD-ID": "359341", "X-Requested-With": "XMLHttpRequest" } });
      return { status: response.status, url: response.url, text: await response.text() };
    }, id));
    this.check();
    this.#validate(result);
    try { return JSON.parse(result.text) as unknown; } catch { throw new AcquisitionFailure("unrecognized media response"); }
  }

  async parseDash(manifest: string): Promise<Array<{ kind: string; url: string; width: number; height: number; bandwidth: number }>> {
    return this.#page.evaluate((xml) => {
      const doc = new DOMParser().parseFromString(xml, "application/xml");
      if (doc.querySelector("parsererror")) return [];
      return [...doc.getElementsByTagNameNS("*", "AdaptationSet")].flatMap((adaptation) => [...adaptation.getElementsByTagNameNS("*", "Representation")].map((rep) => {
        const attr = (name: string) => rep.getAttribute(name) ?? adaptation.getAttribute(name) ?? "";
        const url = rep.getElementsByTagNameNS("*", "BaseURL")[0]?.textContent?.trim() ?? [...adaptation.children].find((element) => element.localName === "BaseURL")?.textContent?.trim() ?? "";
        const content = adaptation.getAttribute("contentType") ?? "";
        const mime = adaptation.getAttribute("mimeType") ?? "";
        const codecs = attr("codecs");
        const width = Number(attr("width"));
        const height = Number(attr("height"));
        const kind = content === "audio" || mime.startsWith("audio/") || codecs.startsWith("mp4a") ? "audio" : content === "video" || mime.startsWith("video/") || width || height ? "video" : "unknown";
        return { kind: String(kind), url, width, height, bandwidth: Number(rep.getAttribute("bandwidth") ?? 0) };
      }));
    }, manifest);
  }

  async savedGrid(): Promise<{ ids: string[]; height: number }> {
    await this.#safety.guard(this.#scheduler.idle());
    await this.verifyPage();
    return this.#page.evaluate(() => ({ ids: [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')].flatMap((a) => {
      if (a.closest("div[class]")?.querySelector('svg[aria-label="Pinned post icon"]')) return [];
      const match = a.getAttribute("href")?.match(/\/(?:p|reel)\/([A-Za-z0-9_-]+)/);
      return match?.[1] ? [match[1]] : [];
    }), height: document.documentElement.scrollHeight }));
  }

  async scroll(height: number): Promise<void> {
    await this.#page.evaluate((height) => window.scrollTo(0, height), height);
    await pause(3000);
    await this.verifyPage();
  }

  async capturedAudio(shortid: string, index: number): Promise<string | null> {
    this.#mediaUrls = [];
    this.#capturingMedia = true;
    try {
      await this.navigate(`/p/${shortid}/`);
      for (let position = 0; position < index; position++) {
        await this.#safety.guard(this.#page.locator('article button[aria-label="Next"]').click({ timeout: 20_000 }));
        await this.verifyPage();
      }
      await this.#safety.guard(this.#page.waitForSelector("video", { timeout: 30_000 }));
      await this.#safety.guard(this.#page.evaluate(async () => {
        const video = document.querySelector("video");
        if (!video) throw new Error("missing video");
        await video.play();
      }));
      for (let attempt = 0; attempt < 20; attempt++) {
        await pause(1000);
        this.check();
        const candidates = this.#mediaUrls.flatMap((value) => {
          try {
            const url = new URL(value);
            const encoded = url.searchParams.get("efg");
            if (!encoded) return [];
            const data: unknown = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
            if (!data || typeof data !== "object" || Array.isArray(data)) return [];
            const record = data as Record<string, unknown>;
            if (!String(record["vencode_tag"] ?? "").toLowerCase().includes("audio")) return [];
            url.searchParams.delete("bytestart");
            url.searchParams.delete("byteend");
            const bitrate = Number(record["bitrate"] ?? 0);
            return [{ url: url.href, bitrate: Number.isFinite(bitrate) ? bitrate : 0 }];
          } catch { return []; }
        });
        if (candidates.length) return candidates.sort((a, b) => b.bitrate - a.bitrate)[0]?.url ?? null;
      }
      return null;
    } finally {
      this.#capturingMedia = false;
      this.#mediaUrls = [];
    }
  }

  async bytes(url: string): Promise<Buffer> {
    this.check();
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/i.test(parsed.hostname)) throw new AcquisitionFailure("unrecognized media host");
    let cancelCapture: () => void = () => {};
    const capture = new Promise<Buffer>((resolve, reject) => {
      let requestId: string | null = null;
      const timer = setTimeout(() => finish(new AcquisitionFailure("media capture timed out")), 120_000);
      const response = (event: { requestId: string; response: { url: string; status: number } }) => {
        if (event.response.url !== url) return;
        if (event.response.status !== 200) { finish(new AcquisitionFailure(`media HTTP ${event.response.status}`)); return; }
        requestId = event.requestId;
      };
      const loaded = (event: { requestId: string }) => {
        if (event.requestId !== requestId) return;
        void this.#cdp.send("Network.getResponseBody", { requestId: event.requestId }).then((body) => {
          if (body.body.length > 140_000_000) { finish(new AcquisitionFailure("media body too large")); return; }
          finish(null, Buffer.from(body.body, body.base64Encoded ? "base64" : "utf8"));
        }, () => finish(new AcquisitionFailure("media response body unavailable")));
      };
      const failed = (event: { requestId: string }) => { if (event.requestId === requestId) finish(new AcquisitionFailure("media request failed")); };
      const finish = (error: Error | null, bytes?: Buffer) => {
        clearTimeout(timer);
        this.#cdp.off("Network.responseReceived", response);
        this.#cdp.off("Network.loadingFinished", loaded);
        this.#cdp.off("Network.loadingFailed", failed);
        if (error) reject(error); else if (bytes?.length) resolve(bytes); else reject(new AcquisitionFailure("empty media body"));
      };
      cancelCapture = () => finish(new AcquisitionFailure("media capture cancelled"));
      this.#cdp.on("Network.responseReceived", response);
      this.#cdp.on("Network.loadingFinished", loaded);
      this.#cdp.on("Network.loadingFailed", failed);
    });
    const fetching = this.#page.evaluate(async (url) => { await fetch(url, { mode: "no-cors", credentials: "omit", cache: "no-store" }); }, url);
    try {
      const result = await this.#safety.guard(Promise.all([capture, fetching]));
      this.check();
      return result[0];
    } finally {
      cancelCapture();
    }
  }

  async finish(): Promise<void> {
    this.#closingRequests = true;
    await this.#safety.guard(this.#scheduler.idle());
    this.check();
  }

  async close(): Promise<void> {
    this.#closingRequests = true;
    await this.#page.close();
    await this.#scheduler.idle();
    await this.#browser.close();
  }
}
