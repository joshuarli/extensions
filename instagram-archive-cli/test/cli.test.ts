import { afterEach, describe, expect, it } from "vitest";
import { basename, join } from "node:path";
import { COMMANDS, parseArgs, USAGE, UsageError } from "../src/args.ts";
import { buildSite } from "../src/build.ts";
import type { ArchiveFs } from "../src/fs.ts";
import { getTarget } from "../src/get.ts";
import { inspectArchive } from "../src/info.ts";
import { assertRunnable, parkJob, readJob } from "../src/job.ts";
import { scanTarget } from "../src/scan.ts";
import { ArchiveDb } from "../src/archive-db.ts";
import { collectionDir, collectionTarget } from "../src/store.ts";
import { targetsFor } from "../src/targets.ts";
import { emptyCollection, encodeCollection, type CollectionKind, type Post } from "../../instagram-archive-core/src/index.ts";
import type { InstagramClient } from "../../instagram-client-core/src/index.ts";
import { InstagramRequestFailure, MediaTooLarge } from "../../instagram-client-core/src/index.ts";
import type { ProgressReporter } from "../../lib/progress.ts";

class MemoryFs implements ArchiveFs {
  readonly files = new Map<string, string>();
  readonly bytes = new Map<string, Uint8Array>();
  private readonly dirs = new Set<string>();
  mkdir(path: string): void {
    let current = path.startsWith("/") ? "/" : "";
    for (const part of path.split("/")) {
      if (part === "") continue;
      current = current === "" || current === "/" ? current + part : current + "/" + part;
      this.dirs.add(current);
    }
  }
  readText(path: string): string | null { return this.files.get(path) ?? null; }
  size(path: string): number | null {
    const bytes = this.bytes.get(path);
    if (bytes !== undefined) return bytes.byteLength;
    const text = this.files.get(path);
    return text === undefined ? null : text.length;
  }
  writeText(path: string, text: string): void { this.mkdir(join(path, "..")); this.files.set(path, text); }
  writeAtomicText(path: string, text: string): void { this.writeText(path, text); }
  writeAtomicBytes(path: string, data: Uint8Array): void { this.mkdir(join(path, "..")); this.bytes.set(path, data); }
  listDirs(path: string): readonly string[] {
    const prefix = path === "" ? "" : path + "/";
    return [...this.dirs]
      .filter((dir) => dir.startsWith(prefix) && !dir.slice(prefix.length).includes("/"))
      .map((dir) => dir.slice(prefix.length));
  }
  listFiles(path: string): readonly string[] {
    const prefix = path === "" ? "" : path + "/";
    return [...this.files.keys(), ...this.bytes.keys()]
      .filter((file) => file.startsWith(prefix) && !file.slice(prefix.length).includes("/"))
      .map((file) => file.slice(prefix.length));
  }
  rename(from: string, to: string): void {
    const bytes = this.bytes.get(from);
    if (bytes !== undefined) {
      this.bytes.delete(from);
      this.bytes.set(to, bytes);
      return;
    }
    const text = this.files.get(from);
    if (text !== undefined) {
      this.files.delete(from);
      this.files.set(to, text);
      return;
    }
    throw new Error("Missing source: " + from);
  }
  exists(path: string): boolean { return this.files.has(path) || this.bytes.has(path); }
  remove(path: string): void { this.files.delete(path); this.bytes.delete(path); }
}

function reporter(): ProgressReporter {
  return { update: () => {}, finish: () => {} };
}

function fakeClient(pages: readonly (readonly unknown[])[]): InstagramClient {
  let index = 0;
  return {
    accountId: "acct-1",
    session: { accountId: "acct-1", cookies: {} },
    operations: [],
    openProfile: async () => ({ username: "alice", query: { docId: "1", variables: {} } }),
    openTaggedProfile: async () => ({ username: "alice", query: { docId: "2", variables: {} } }),
    profilePage: async () => ({
      posts: pages[index++] ?? [],
      cursor: index < pages.length ? "cursor-" + index : null,
      hasNext: index < pages.length,
    }),
    taggedPage: async () => ({
      posts: pages[index++] ?? [],
      cursor: index < pages.length ? "cursor-" + index : null,
      hasNext: index < pages.length,
    }),
    profileInfo: async () => "1",
    mediaInfo: async () => ({}),
    savedShortcodes: async () => [],
    followingPage: async () => ({ users: [], cursor: null }),
    postPage: async () => [],
    hqTracks: async () => null,
    mediaBytes: async () => new Uint8Array([1]),
    capture: () => () => {},
    close: async () => {},
  } as unknown as InstagramClient;
}

const POST = { code: "abc", image_versions2: { candidates: [{ url: "https://cdn/x.jpg", width: 10, height: 10 }] } };

describe("parseArgs", () => {
  it("accepts an explicit opaque account ID only for Instagram-connected commands", () => {
    for (const command of ["scan", "get", "update", "following"]) {
      const parsed = parseArgs([command, "--expected-account-id=fixture-account"]);
      expect(parsed.kind === "run" && parsed.options.expectedAccountId).toBe("fixture-account");
    }
    for (const command of ["build", "compact", "info"]) {
      expect(() => parseArgs([command, "--expected-account-id", "fixture-account"])).toThrow(UsageError);
    }
    expect(() => parseArgs(["scan", "--expected-account-id="])).toThrow(UsageError);
    expect(() => parseArgs(["scan", "--expected-account-id", "id with spaces"])).toThrow(UsageError);
  });


  it("admits and advertises only working commands and options", () => {
    expect(COMMANDS).toEqual(["scan", "get", "update", "build", "compact", "info", "following"]);
    for (const command of COMMANDS) {
      const parsed = parseArgs([command, "--out", "/archive"]);
      expect(parsed.kind === "run" && parsed.options.command).toBe(command);
      expect(USAGE).toMatch(new RegExp("^  " + command + "\\s", "m"));
    }
    for (const command of ["follow", "get-post"]) {
      expect(() => parseArgs([command])).toThrow(/Unknown command/);
      expect(USAGE).not.toMatch(new RegExp("^  " + command + "\\s", "m"));
    }
    for (const flag of ["--refresh", "--dry-run"]) {
      expect(() => parseArgs(["info", flag])).toThrow(/Unknown option/);
      expect(USAGE).not.toContain(flag);
    }
  });

  it("parses a scan target and options", () => {
    const parsed = parseArgs(["scan", "@alice", "--out", "/archive", "--limit", "2", "--saved"]);
    expect(parsed.kind).toBe("run");
    if (parsed.kind !== "run") return;
    expect(parsed.options).toMatchObject({
      command: "scan", outRoot: "/archive", limit: 2, collection: "saved", targets: ["@alice"],
    });
  });

  it("parses --tagged and rejects it with --saved", () => {
    const parsed = parseArgs(["update", "--tagged", "@alice"]);
    expect(parsed.kind === "run" && parsed.options).toMatchObject({ collection: "tagged", targets: ["@alice"] });
    expect(() => parseArgs(["update", "--tagged", "--saved", "@alice"])).toThrow(/cannot be combined/);
  });

  it("derives a distinct tagged collection key", () => {
    expect(collectionTarget("@alice", "tagged")).toEqual({ key: "alice-tagged", kind: "tagged", username: "alice" });
    expect(collectionTarget("@alice", "profile")).toEqual({ key: "alice", kind: "profile", username: "alice" });
    expect(collectionTarget("@alice", "saved")).toEqual({ key: "alice-saved", kind: "saved", username: "alice" });
  });

  it("pauses 1500 ms by default, accepts 0, and rejects the retired --jobs", () => {
    const parsed = parseArgs(["get", "@alice"]);
    expect(parsed.kind === "run" && parsed.options.pauseMs).toBe(1500);
    const off = parseArgs(["get", "@alice", "--pause-ms", "0"]);
    expect(off.kind === "run" && off.options.pauseMs).toBe(0);
    expect(() => parseArgs(["get", "@alice", "--pause-ms", "-1"])).toThrow(UsageError);
    expect(() => parseArgs(["get", "@alice", "--jobs", "2"])).toThrow(/Unknown option/);
  });

  it("rejects an unknown command and a bad limit", () => {
    expect(() => parseArgs(["nope"])).toThrow(UsageError);
    expect(() => parseArgs(["scan", "@alice", "--limit", "0"])).toThrow(/positive integer/);
  });

  it("caps media at 512 MB by default and accepts size suffixes", () => {
    const parsed = parseArgs(["get", "@alice"]);
    expect(parsed.kind === "run" && parsed.options.maxMediaBytes).toBe(512 * 1024 * 1024);
    const sized = parseArgs(["get", "@alice", "--max-media-size", "1M"]);
    expect(sized.kind === "run" && sized.options.maxMediaBytes).toBe(1024 * 1024);
    const unlimited = parseArgs(["get", "@alice", "--max-media-size", "0"]);
    expect(unlimited.kind === "run" && unlimited.options.maxMediaBytes).toBe(0);
    expect(() => parseArgs(["get", "@alice", "--max-media-size", "big"])).toThrow(UsageError);
  });
});

describe("parked job", () => {
  it("blocks later runs until resume is passed", () => {
    const fs = new MemoryFs();
    parkJob(fs, "/archive", {
      reason: "rate_limit", message: "429", operation: "profile.posts",
      collection: "alice", lastCompleted: "abc", parkedAt: "2026-11-25T00:00:00Z",
    });
    expect(() => assertRunnable(fs, "/archive", false)).toThrow(/--resume/);
    expect(readJob(fs, "/archive")?.collection).toBe("alice");
    expect(() => assertRunnable(fs, "/archive", true)).not.toThrow();
  });
});

const openDatabases: ArchiveDb[] = [];

function openDb(legacy?: { fs: ArchiveFs; root: string }): ArchiveDb {
  const db = new ArchiveDb(":memory:", legacy);
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  for (const db of openDatabases.splice(0)) db.close();
});

function seedPosts(db: ArchiveDb, dir: string, posts: readonly Post[], kind: CollectionKind = "profile"): void {
  db.commitScan(emptyCollection(kind, basename(dir).slice(1)), posts, "2026-11-25T00:00:00Z");
}

describe("legacy import", () => {
  it("rejects a post missing a caption at its line number", () => {
    const fs = new MemoryFs();
    const dir = "/archive/@alice";
    const valid = { shortcode: "abc", username: "alice", postType: "image", caption: null, media: [] };
    const malformed = { shortcode: "def", username: "alice", postType: "image", media: [] };
    fs.writeText(join(dir, "state.json"), encodeCollection(emptyCollection("profile", "alice")));
    fs.writeText(join(dir, "records.jsonl"), JSON.stringify(valid) + "\n" + JSON.stringify(malformed) + "\n");
    expect(() => openDb({ fs, root: "/archive" })).toThrow(/line 2/);
  });

  it("imports flattened collections by their state file and ignores other root entries", () => {
    const fs = new MemoryFs();
    fs.writeText("/archive/@alice/state.json", encodeCollection(emptyCollection("profile", "alice")));
    fs.mkdir("/archive/@incomplete");
    fs.writeText("/archive/index.html", "");
    expect(openDb({ fs, root: "/archive" }).listCollections()).toEqual(["alice"]);
  });
});

describe("scanTarget", () => {
  it("asks for the signed-in account's Saved tab when --saved has no target", async () => {
    const db = openDb();
    const requested: (string | null | undefined)[] = [];
    const client = fakeClient([]);
    client.savedShortcodes = async (_signal, username) => { requested.push(username); return ["abc"]; };
    const deps = { client, db, reporter: reporter(), now: () => 0, signal: new AbortController().signal, pause: async () => {} };
    for (const options of [{ collection: "saved" as const, targets: [] }, { collection: "profile" as const, targets: [] }]) {
      for (const target of targetsFor(options, db)) await scanTarget({ target, limit: null }, deps, () => {});
    }
    expect(requested).toEqual([null, null]);
    expect(db.postShortcodes("account-saved")).toEqual(["abc"]);
  });

  it("rescans stored profile, saved and tagged collections under their own kind", async () => {
    const db = openDb();
    for (const [kind, key] of [["profile", "alice"], ["saved", "carol-saved"], ["tagged", "bob-tagged"], ["profile", "dave-saved"]] as const) {
      db.commitScan(emptyCollection(kind, key), [], "2026-11-25T00:00:00Z");
    }
    const requested: string[] = [];
    const client = fakeClient([]);
    client.savedShortcodes = async (_signal, username) => { requested.push("saved " + username); return []; };
    client.openProfile = async (username) => { requested.push("profile " + username); return { username, query: { docId: "1", variables: {} } }; };
    client.openTaggedProfile = async (username) => { requested.push("tagged " + username); return { username, query: { docId: "2", variables: {} } }; };
    for (const target of targetsFor({ collection: "profile", targets: [] }, db)) {
      await scanTarget(
        { target, limit: null },
        { client, db, reporter: reporter(), now: () => 0, signal: new AbortController().signal, pause: async () => {} },
        () => {},
      );
    }
    expect(requested).toEqual(["profile alice", "tagged bob", "saved carol", "profile dave-saved"]);
    expect(db.listCollections().map((key) => db.collection(key)?.complete)).toEqual([true, true, true, true]);
  });

  it("leaves a saved collection unrecorded when the Saved tab is not recognized", async () => {
    const db = openDb();
    const parked: string[] = [];
    const client = fakeClient([]);
    client.savedShortcodes = async () => { throw new InstagramRequestFailure("unrecognized", "not saved", "saved"); };
    await expect(scanTarget(
      { target: collectionTarget(null, "saved"), limit: null },
      { client, db, reporter: reporter(), now: () => 0, signal: new AbortController().signal, pause: async () => {} },
      (failure, key) => { parked.push(failure.kind + ":" + key); },
    )).rejects.toThrow("not saved");
    expect(parked).toEqual(["unrecognized:account-saved"]);
    expect(db.collection("account-saved")).toBeUndefined();
  });

  it("records posts, checkpoints the cursor, and survives a resume", async () => {
    const db = openDb();
    const client = fakeClient([[POST], [POST, { code: "def", video_versions: [{ url: "https://cdn/v.mp4", width: 1, height: 1 }] }]]);
    const first = await scanTarget(
      { target: collectionTarget("@alice", "profile"), limit: null },
      { client, db, reporter: reporter(), now: () => 0, signal: new AbortController().signal, pause: async () => {} },
      () => {},
    );
    expect(first.written).toBe(2);
    const dir = collectionDir("/archive", "alice");
    expect(db.posts(basename(dir).slice(1)).map((post) => post.shortcode)).toEqual(["abc", "def"]);
    expect(db.collection("alice")?.complete).toBe(true);

    const second = await scanTarget(
      { target: collectionTarget("@alice", "profile"), limit: null },
      { client: fakeClient([[POST]]), db, reporter: reporter(), now: () => 0, signal: new AbortController().signal, pause: async () => {} },
      () => {},
    );
    expect(second.written).toBe(0);
    expect(db.posts(basename(dir).slice(1))).toHaveLength(2);
  });

  it("records tagged posts in their own collection with the original author", async () => {
    const db = openDb();
    const taggedPost = { code: "t1", user: { username: "bob" }, media_type: 2, product_type: "clips", image_versions2: { candidates: [{ url: "https://cdn/t.jpg", width: 4, height: 4 }] } };
    const summary = await scanTarget(
      { target: collectionTarget("@alice", "tagged"), limit: null },
      { client: fakeClient([[taggedPost]]), db, reporter: reporter(), now: () => 0, signal: new AbortController().signal, pause: async () => {} },
      () => {},
    );
    expect(summary.key).toBe("alice-tagged");
    const dir = collectionDir("/archive", "alice-tagged");
    expect(db.posts(basename(dir).slice(1)).map((post) => [post.shortcode, post.username])).toEqual([["t1", "bob"]]);
    expect(db.collection("alice-tagged")?.kind).toBe("tagged");
  });

  it("keeps the cursor on a partially captured page until the rest is recorded", async () => {
    const db = openDb();
    const later = { ...POST, code: "def" };
    const client = fakeClient([[POST], [later, { ...POST, code: "ghi" }]]);
    const deps = { client, db, reporter: reporter(), now: () => 0, signal: new AbortController().signal, pause: async () => {} };
    await scanTarget({ target: collectionTarget("alice", "profile"), limit: 2 }, deps, () => {});
    expect(db.collection("alice")).toMatchObject({ cursor: "cursor-1", complete: false });
    expect(db.postShortcodes("alice").sort()).toEqual(["abc", "def"]);

    const resumed = fakeClient([[later, { ...POST, code: "ghi" }]]);
    const page = resumed.profilePage;
    const resumeClient = {
      ...resumed,
      profilePage: (session: Parameters<typeof page>[0], cursor: string | null) => {
        expect(cursor).toBe("cursor-1");
        return page(session, cursor);
      },
    };
    await scanTarget({ target: collectionTarget("alice", "profile"), limit: null }, { ...deps, client: resumeClient }, () => {});
    expect(db.postShortcodes("alice").sort()).toEqual(["abc", "def", "ghi"]);
    expect(db.collection("alice")).toMatchObject({ cursor: null, complete: true });
  });

  it("parks the job and keeps saved records on a rate limit", async () => {
    const db = openDb();
    const client = fakeClient([[POST]]);
    (client as unknown as { profilePage: () => Promise<unknown> }).profilePage = async () => {
      throw new InstagramRequestFailure("rate_limit", "429", "profile.posts");
    };
    const parked: string[] = [];
    await expect(scanTarget(
      { target: collectionTarget("@alice", "profile"), limit: null },
      { client, db, reporter: reporter(), now: () => 0, signal: new AbortController().signal, pause: async () => {} },
      (failure, key) => { parked.push(failure.kind + ":" + key); },
    )).rejects.toMatchObject({ kind: "rate_limit" });
    expect(parked).toEqual(["rate_limit:alice"]);
    const dir = collectionDir("/archive", "alice");
    expect(db.posts(basename(dir).slice(1))).toHaveLength(0);
  });
});

describe("pacing", () => {
  it("pauses between scan pages, not before the first", async () => {
    const db = openDb();
    const events: string[] = [];
    const client = fakeClient([[POST], [{ code: "def", image_versions2: POST.image_versions2 }]]);
    const profilePage = client.profilePage.bind(client);
    (client as unknown as { profilePage: typeof profilePage }).profilePage = async (...args) => {
      events.push("page");
      return profilePage(...args);
    };
    await scanTarget(
      { target: collectionTarget("@alice", "profile"), limit: null },
      { client, db, reporter: reporter(), now: () => 0, signal: new AbortController().signal, pause: async () => { events.push("pause"); } },
      () => {},
    );
    expect(events).toEqual(["page", "pause", "page"]);
  });

  it("pauses between posts during get, not before the first", async () => {
    const fs = new MemoryFs();
    const db = openDb();
    const dir = collectionDir("/archive", "alice");
    const image = (shortcode: string) => ({ shortcode, username: "alice", postType: "image" as const, caption: null, media: [{ url: "https://cdn/" + shortcode + ".jpg", kind: "image" as const, width: 1, height: 1 }] });
    fs.mkdir(dir);
    seedPosts(db, dir, [image("abc"), image("def")]);
    const events: string[] = [];
    const client = fakeClient([]);
    (client as unknown as { mediaBytes: (url: string) => Promise<Uint8Array> }).mediaBytes = async (url) => {
      events.push("fetch " + url);
      return new Uint8Array([1]);
    };
    const summary = await getTarget(
      { outRoot: "/archive", key: "alice", kind: "profile", mediaDir: "media", limit: null, maxMediaBytes: 0 },
      { client, fs, db, deduplicate: async () => 0, reporter: reporter(), signal: new AbortController().signal, pause: async () => { events.push("pause"); } },
      () => {},
    );
    expect(summary.downloaded).toBe(2);
    expect(fs.listFiles(join(dir, "media"))).toEqual(["abc.jpg", "def.jpg"]);
    expect(events).toEqual(["fetch https://cdn/abc.jpg", "pause", "fetch https://cdn/def.jpg"]);
  });
});

describe("resolved media", () => {
  it("persists media found on the post page and marks the post complete", async () => {
    const fs = new MemoryFs();
    const db = openDb();
    const dir = collectionDir("/archive", "alice");
    const post = { shortcode: "abc", username: "alice", postType: "image" as const, caption: null, media: [] };
    fs.mkdir(dir);
    seedPosts(db, dir, [post]);
    const client = fakeClient([]);
    (client as unknown as { postPage: (shortcode: string) => Promise<unknown> }).postPage = async () => [
      { url: "https://cdn/abc.jpg", kind: "image", width: 10, height: 10 },
    ];
    const summary = await getTarget(
      { outRoot: "/archive", key: "alice", kind: "profile", mediaDir: "media", limit: null, maxMediaBytes: 0 },
      { client, fs, db, deduplicate: async () => 0, reporter: reporter(), signal: new AbortController().signal, pause: async () => {} },
      () => {},
    );
    expect(summary).toMatchObject({ downloaded: 1, skipped: 0, failed: 0, remaining: 0 });
    expect(db.posts(basename(dir).slice(1))[0]?.media).toEqual([{ url: "https://cdn/abc.jpg", kind: "image", width: 10, height: 10 }]);
    expect(fs.listFiles(join(dir, "media"))).toEqual(["abc.jpg"]);
  });
});

describe("buildSite", () => {
  it("renders each collection, the index and the README with relative media paths", () => {
    const fs = new MemoryFs();
    const db = openDb();
    const dir = collectionDir("/archive", "alice");
    const savedDir = collectionDir("/archive", "alice-saved");
    fs.mkdir(dir);
    seedPosts(db, dir, [{
      shortcode: "abc", username: "alice", postType: "image", caption: "a caption",
      media: [{ url: "https://cdn/a.jpg", kind: "image", width: 1, height: 1 }],
    }]);
    db.commitScan(emptyCollection("profile", "alice"), [], "2026-11-25T00:00:00Z");
    fs.mkdir(savedDir);
    db.commitScan(emptyCollection("saved", "alice-saved"), [], "2026-11-25T00:00:00Z");
    const finished: string[] = [];
    const summary = buildSite(fs, db, "/archive", {
      update: () => {},
      finish: (note) => { finished.push(note ?? ""); },
    });

    expect(summary).toEqual({ collections: 2, posts: 1, indexPath: "/archive/index.html" });
    expect(finished).toEqual(["built 2 collections, 1 posts (9 written, 0 unchanged)"]);
    const index = fs.readText("/archive/index.html");
    expect(index).toContain('<a href="@alice/alice.html">alice</a>');
    expect(index).toContain('<a href="@alice-saved/alice-saved.html">alice-saved</a>');
    expect(fs.readText("/archive/README.md")).toContain("Each `@name` folder is one collection");
    expect(fs.readText("/archive/site.css")).toContain("img,video{max-width:100%");
    const page = fs.readText(join(dir, "alice.html"));
    expect(page).toContain('<article id="abc">');
    expect(page).toContain('<img src="media/abc.jpg" alt="abc" loading="lazy">');
    expect(JSON.parse(fs.readText(join(dir, "data", "alice.json")) ?? "null")).toEqual([{
      kind: "profile", shortcode: "abc", username: "alice", postType: "image", caption: "a caption", media: ["abc.jpg"],
    }]);
    expect(fs.readText(join(savedDir, "alice-saved.html"))).toContain("<h1>alice-saved</h1>");
  });

  it("renders a tagged collection with an author marker and a tagged data kind", () => {
    const fs = new MemoryFs();
    const db = openDb();
    const dir = collectionDir("/archive", "alice-tagged");
    fs.mkdir(dir);
    seedPosts(db, dir, [{
      shortcode: "abc", username: "bob", postType: "image", caption: null, media: [],
    }], "tagged");
    buildSite(fs, db, "/archive", { update: () => {}, finish: () => {} });
    expect(fs.readText(join(dir, "alice-tagged.html"))).toContain("Tagged post by @bob");
    expect(JSON.parse(fs.readText(join(dir, "data", "alice-tagged.json")) ?? "null")).toMatchObject([{ kind: "tagged" }]);
  });
});

describe("inspectArchive", () => {
  it("counts posts and labels saved and tagged collections separately from profiles", () => {
    const fs = new MemoryFs();
    const db = openDb();
    const dir = collectionDir("/archive", "alice");
    const savedDir = collectionDir("/archive", "alice-saved");
    const taggedDir = collectionDir("/archive", "alice-tagged");
    fs.mkdir(dir);
    seedPosts(db, dir, [{
      shortcode: "abc", username: "alice", postType: "image", caption: null, media: [],
    }]);
    db.commitScan(emptyCollection("profile", "alice"), [], "2026-11-25T00:00:00Z");
    fs.mkdir(savedDir);
    db.commitScan(emptyCollection("saved", "alice-saved"), [], "2026-11-25T00:00:00Z");
    fs.mkdir(taggedDir);
    db.commitScan(emptyCollection("tagged", "alice-tagged"), [], "2026-11-25T00:00:00Z");

    expect(inspectArchive(db)).toEqual({
      collections: 3, posts: 1, names: ["@alice: 1", "Saved from @alice: 0", "Tagged from @alice: 0"],
    });
  });

  it("trusts state.json when a username ends in a collection suffix", () => {
    const fs = new MemoryFs();
    const db = openDb();
    const dir = collectionDir("/archive", "alice-tagged");
    fs.mkdir(dir);
    seedPosts(db, dir, [{
      shortcode: "abc", username: "alice-tagged", postType: "image", caption: null, media: [],
    }]);
    db.commitScan(emptyCollection("profile", "alice-tagged"), [], "2026-11-25T00:00:00Z");

    expect(inspectArchive(db).names).toEqual(["@alice-tagged: 1"]);
    buildSite(fs, db, "/archive", { update: () => {}, finish: () => {} });
    const data = JSON.parse(fs.readText(join(dir, "data", "alice-tagged.json")) ?? "null") as { kind: string }[];
    expect(data[0]?.kind).toBe("profile");
  });
});

describe("media size limit", () => {
  it("counts oversized media as skipped without writing it", async () => {
    const fs = new MemoryFs();
    const db = openDb();
    const dir = collectionDir("/archive", "alice");
    fs.mkdir(dir);
    seedPosts(db, dir, [{
      shortcode: "abc", username: "alice", postType: "image", caption: null,
      media: [{ url: "https://cdn/abc.jpg", kind: "image", width: 1, height: 1 }],
    }]);
    const client = fakeClient([]);
    (client as unknown as { mediaBytes: (url: string) => Promise<Uint8Array> }).mediaBytes = async () => {
      throw new MediaTooLarge(2048);
    };
    const summary = await getTarget(
      { outRoot: "/archive", key: "alice", kind: "profile", mediaDir: "media", limit: null, maxMediaBytes: 1024 },
      { client, fs, db, deduplicate: async () => 0, reporter: reporter(), signal: new AbortController().signal, pause: async () => {} },
      () => {},
    );
    expect(summary).toMatchObject({ downloaded: 0, skipped: 1, failed: 0, remaining: 1 });
    expect(fs.exists(join(dir, "media", "abc.jpg"))).toBe(false);
  });
});
