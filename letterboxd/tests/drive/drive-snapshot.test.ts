import { type ChildProcess, execFile, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../../lib/test/tmp.ts";
import { openFilms, saveFilms } from "./archive-writer.ts";
import { LoopbackDrive } from "./loopback-drive.ts";

const GDRIVE = process.env["GDRIVE"] ?? "gdrive";
// The temporary HOME hides the pinned runtime, so these tests need an explicit one.
const installed = process.env["DL_XSH"] !== undefined && spawnSync(GDRIVE, ["--version"]).status === 0;
const letterboxd = join(import.meta.dirname, "../..");
const ops = join(letterboxd, "ops");
const CHUNK = 8 * 1024 * 1024;
const SNAPSHOT = /published generation=(\S+) id=(\S+) .* films=(\d+)/g;

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

const SYNOPSIS = randomBytes(24 * 1024).toString("base64");

describe.skipIf(!installed)("drive snapshots through the installed gdrive and DL_XSH", () => {
  let home: string;
  let live: string;
  let drive: LoopbackDrive;
  let environment: NodeJS.ProcessEnv;
  let writer: ChildProcess | undefined;

  beforeEach(async () => {
    home = makeTempDir("letterboxd-drive-");
    const archive = join(home, "letterboxd");
    mkdirSync(archive);
    live = join(archive, "letterboxd.sqlite");
    drive = new LoopbackDrive();
    await drive.start();
    environment = {
      ...process.env,
      HOME: home,
      DL_ROOT: home,
      TMPDIR: home,
      GDRIVE,
      GDRIVE_LOOPBACK_PORT: String(drive.port),
      GDRIVE_PROFILE: "archive",
      PATH: [join(home, "bin"), process.env["PATH"]].join(delimiter),
      SNAPSHOT_RESERVE_BYTES: "0",
    };
    for (const name of ["XDG_CONFIG_HOME", "XDG_STATE_HOME", "SNAPSHOT_ROOT", "SNAPSHOT_ZSTD", "SNAPSHOT_KEEP"]) delete environment[name];
  });

  afterEach(() => {
    writer?.kill("SIGKILL");
    writer = undefined;
    drive.stop();
    rmSync(home, { recursive: true, force: true });
  });

  function run(command: string, args: string[], extra: NodeJS.ProcessEnv = {}): Promise<Result> {
    return new Promise((resolve) => {
      const child = execFile(command, args, { env: { ...environment, ...extra } }, (_error, stdout, stderr) => {
        resolve({ code: child.exitCode ?? -1, stdout, stderr });
      });
    });
  }

  const snapshot = (args: string[], extra?: NodeJS.ProcessEnv): Promise<Result> =>
    run("sh", [join(ops, "drive-snapshot.sh"), ...args], extra);

  async function backUp(): Promise<void> {
    expect(await run(join(letterboxd, "../xsh/run"), [join(ops, "sqlite-backup.xsh"), live, `${live}.backup`])).toMatchObject({ code: 0 });
  }

  function save(count: number): void {
    const database = openFilms(live);
    saveFilms(database, 1, count, SYNOPSIS);
    database.close();
  }

  async function publish(extra?: NodeJS.ProcessEnv): Promise<{ generation: string; id: string; films: number }[]> {
    const result = await snapshot(["publish"], extra);
    expect(result, result.stderr).toMatchObject({ code: 0 });
    return [...result.stdout.matchAll(SNAPSHOT)].map(([, generation = "", id = "", films]) => ({ generation, id, films: Number(films) }));
  }

  /** Complete the browser consent that only a person completes against Google. */
  async function signIn(): Promise<void> {
    mkdirSync(join(home, "bin"));
    const visit = "const q = new URL(process.argv[1]).searchParams; fetch(q.get('redirect_uri') + '?code=browser-code&state=' + q.get('state'))";
    for (const opener of ["open", "xdg-open"]) {
      const path = join(home, "bin", opener);
      writeFileSync(path, `#!/bin/sh\n'${process.execPath}' -e "${visit}" "$1" &\n`);
      chmodSync(path, 0o755);
    }
    const client = join(home, "client.json");
    writeFileSync(client, JSON.stringify({ installed: { client_id: "loopback", client_secret: "loopback" } }));
    expect(await run(GDRIVE, ["login", "--client-json", client, "--json"])).toMatchObject({ code: 0 });
    expect(await run(GDRIVE, ["mb", "drive://archives", "--json"])).toMatchObject({ code: 0 });
  }

  it("publishes a consistent snapshot of a database that is being written", { timeout: 60_000 }, async () => {
    await signIn();
    writer = spawn(process.execPath, [join(import.meta.dirname, "archive-writer.ts"), live, SYNOPSIS], { stdio: "inherit" });
    const exited = once(writer, "exit");
    const size = (): number => (existsSync(live) ? readFileSync(live).length : 0);
    await expect.poll(size, { timeout: 30_000 }).toBeGreaterThan(2 * CHUNK);
    await backUp();
    const [published] = await publish();
    writer.kill("SIGTERM");
    expect(await exited).toEqual([0, null]);

    expect(published?.films).toBeGreaterThan(0);
    const uploaded = drive.named(".sqlite");
    expect(uploaded.id).toBe(published?.id);
    expect(uploaded.bytes.equals(readFileSync(`${live}.backup`))).toBe(true);

    rmSync(`${live}.backup`);
    const restored = join(home, "restored/letterboxd.sqlite");
    expect(await snapshot(["restore", published?.generation ?? "", restored])).toMatchObject({ code: 0 });
    const films = published?.films;
    const database = new DatabaseSync(restored, { readOnly: true });
    expect(database.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(database.prepare("SELECT count(*) AS films, max(id) AS last, count(DISTINCT synopsis) AS texts, min(synopsis) AS synopsis FROM films").get())
      .toEqual({ films, last: films, texts: 1, synopsis: SYNOPSIS });
    database.close();
    const current = new DatabaseSync(live, { readOnly: true });
    expect(current.prepare("SELECT count(*) AS n FROM films").get()?.["n"]).toBeGreaterThan(films ?? 0);
    current.close();
  });

  it("finishes an interrupted generation before it publishes a newer backup", { timeout: 240_000 }, async () => {
    await signIn();
    save(600);
    await backUp();
    drive.chunkBudget = 1;
    const failed = await snapshot(["publish"]);
    expect(failed).toMatchObject({ code: 7, stdout: "" });
    expect(failed.stderr).toContain("retryable_transfer");
    expect(drive.objects.filter((object) => object.name.includes("sqlite") || object.name.includes("manifest"))).toEqual([]);

    drive.chunkBudget = Number.POSITIVE_INFINITY;
    const resumed = await publish();
    expect(resumed).toHaveLength(1);
    expect(drive.chunks).toEqual([0, CHUNK, 2 * CHUNK, 0]);
    expect(await snapshot(["verify", resumed[0]?.generation ?? ""])).toMatchObject({ code: 0 });
    expect(await publish()).toEqual([]);

    // Generation names have one-second resolution.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    save(601);
    await backUp();
    drive.chunkBudget = 0;
    expect(await snapshot(["publish"])).toMatchObject({ code: 7 });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    save(602);
    await backUp();
    drive.chunkBudget = Number.POSITIVE_INFINITY;
    expect((await publish({ SNAPSHOT_KEEP: "1" })).map(({ films }) => films)).toEqual([601, 602]);
    expect(readdirSync(join(home, ".work"))).toHaveLength(1);
  });

  it("restores a compressed generation and refuses a tampered one", { timeout: 60_000 }, async () => {
    await signIn();
    save(3);
    await backUp();
    const [published] = await publish({ SNAPSHOT_ZSTD: "1" });
    const generation = published?.generation ?? "";
    expect(await snapshot(["verify", generation])).toMatchObject({ code: 0 });
    const restored = join(home, "restored.sqlite");
    expect(await snapshot(["restore", generation, restored])).toMatchObject({ code: 0 });
    const database = new DatabaseSync(restored, { readOnly: true });
    expect(database.prepare("SELECT count(*) AS n FROM films").get()).toEqual({ n: 3 });
    database.close();

    writeFileSync(restored, "preexisting");
    const manifest = drive.named(".manifest.json");
    const original = manifest.bytes;
    manifest.bytes = Buffer.from(original.toString().replace(/"archive_sha256": "[0-9a-f]+"/, '"archive_sha256": "0"'));
    expect((await snapshot(["restore", generation, restored])).stderr).toContain("archive hash mismatch");
    manifest.bytes = original;
    writeFileSync(`${restored}-wal`, "pending");
    expect((await snapshot(["restore", generation, restored])).stderr).toContain("unfinished changes");
    expect((await snapshot(["restore", generation, live])).stderr).toContain("live archive");
    expect(readFileSync(restored, "utf8")).toBe("preexisting");
    expect(readdirSync(home).filter((name) => name.startsWith(".drive-snapshot"))).toEqual([]);
  });

  it("refuses to publish without a backup or a sign-in", { timeout: 30_000 }, async () => {
    expect(await snapshot(["publish"])).toMatchObject({ code: 1, stderr: expect.stringContaining("no backup") as string });
    save(1);
    await backUp();
    expect(await snapshot(["publish"])).toMatchObject({ code: 4, stderr: expect.stringContaining("auth") as string });
    expect(drive.objects).toEqual([]);
  });
});

describe("interruption of operations with isolated children", () => {
  it.each(["supervised-crawl", "crawl-watchdog", "drive-snapshot"])("reaps %s and keeps completed data", async name => {
    const root = makeTempDir("ops-interrupt-");
    const local = join(root, "letterboxd", "ops");
    const launcher = join(root, "xsh", "run");
    const marker = join(root, "child");
    const target = join(root, "restored");
    const lease = join(root, ".work", "tmp", "letterboxd-watchdog.lock");
    mkdirSync(local, { recursive: true });
    mkdirSync(join(root, "xsh"));
    for (const file of [name + ".xsh", "interruption.xsh", "supervision.xsh"]) {
      copyFileSync(join(ops, file), join(local, file));
    }
    writeFileSync(launcher, "#!/bin/sh\necho $$ >> \"$MARKER\"\nexec sleep 30\n", { mode: 0o755 });
    writeFileSync(target, "kept");
    const args = name === "drive-snapshot" ? ["restore", "20260101T000000Z", target] : [];
    const child = spawn(join(letterboxd, "../xsh/run"), [join(local, name + ".xsh"), ...args], {
      cwd: root, env: { ...process.env, DL_ROOT: root, GDRIVE: launcher, MARKER: marker, XSH_MODULE_PATH: "" },
    });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    const exit = once(child, "exit");
    try {
      await vi.waitFor(() => expect(existsSync(name === "crawl-watchdog" ? lease : marker), stderr).toBe(true), 5000);
      child.kill("SIGINT");
      expect(await exit, stderr).toEqual([null, "SIGINT"]);
      expect(stderr).toContain("Interrupted. Completed files are kept.");
      if (name !== "crawl-watchdog") {
        const ids = readFileSync(marker, "utf8").trim().split("\n");
        expect(ids).toHaveLength(1);
        expect(() => process.kill(Number(ids[0]), 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      }
      expect(readFileSync(target, "utf8")).toBe("kept");
      expect(readdirSync(root).sort()).toEqual(name === "drive-snapshot"
        ? ["child", "letterboxd", "restored", "xsh"]
        : name === "crawl-watchdog" ? [".work", "letterboxd", "restored", "xsh"]
        : [".work", "child", "letterboxd", "restored", "xsh"]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      rmSync(root, { recursive: true, force: true });
    }
  }, 12000);
});
