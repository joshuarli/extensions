import { Effect, Schema } from "effect";
import {
  CapturePayloadSchema,
  type CapturePayload,
} from "./message-contract.ts";
import {
  ArchiveBuildError,
  CaptureFailedError,
  DownloadFailedError,
  SaveInProgressError,
  type CaptureFailureKind,
} from "./errors.ts";
import { buildArchiveFilename, originPathName, resourceEntryName } from "./filename.ts";
import { buildPolyglot, buildInlinePolyglot, type PolyglotResource } from "./polyglot.ts";
import { collectModuleSpecifiers, missingResourceToken, resourceTokenPrefix } from "./inject/capture.ts";
import { capturePolicy } from "./policy.ts";
import { downloadArchive } from "./downloads.ts";

export interface SaveTab {
  id?: number | undefined;
  url?: string | undefined;
  title?: string | undefined;
}

export interface SaveDependencies {
  executeCapture: (tabId: number, saveId: string) => Promise<unknown>;
  fetchResource: (url: string, pageUrl: string) => Promise<{ data: Uint8Array; mime: string }>;
  downloadBlob: (blob: Blob, filename: string) => Promise<number>;
  loadLoaderSource: () => Promise<string>;
  setActionState: (tabId: number, title: string, badge: string) => Promise<void>;
  log: (...args: readonly unknown[]) => void;
  nowMs: () => number;
  archiveKind?: "appended" | "portable" | undefined;
}

export interface SaveOutcome {
  filename: string;
  downloadId: number;
  missingCount: number;
  degraded: boolean;
}

export type SaveError =
  | CaptureFailedError
  | ArchiveBuildError
  | DownloadFailedError
  | SaveInProgressError;

const restrictedPagePattern = /^(chrome|chrome-extension|edge|about|view-source|devtools|chrome-search):/i,
  accessDeniedPattern = /cannot access|no tab with id|frame was removed|receiving end does not exist/i;

function classifyCaptureFailure(
  tabId: number,
  tabUrl: string | undefined,
  error: unknown,
): CaptureFailedError {
  const message = error instanceof Error ? error.message : String(error);
  const kind: CaptureFailureKind =
    (tabUrl !== undefined && restrictedPagePattern.test(tabUrl)) || accessDeniedPattern.test(message)
      ? "tab-not-accessible"
      : "capture-rejected";
  return new CaptureFailedError(tabId, kind, `Capture failed for tab ${tabId}: ${message}`, error);
}

function failureTitle(error: SaveError): string {
  if (error._tag === "SaveInProgressError") return "Onefile is already saving this tab";
  if (error._tag === "CaptureFailedError") {
    return error.kind === "tab-not-accessible" ? "Onefile cannot save this page" : "Onefile capture failed";
  }
  if (error._tag === "ArchiveBuildError") return "Onefile could not build the archive";
  return "Onefile download failed";
}

export function saveTab(
  tab: SaveTab,
  deps: SaveDependencies,
  inFlight: Map<number, string>,
): Effect.Effect<SaveOutcome, SaveError> {
  if (tab.id === undefined) {
    return Effect.fail(new CaptureFailedError(-1, "capture-rejected", "Save needs a tab id."));
  }
  const tabId = tab.id;
  if (inFlight.has(tabId)) {
    return Effect.promise(() =>
      deps.setActionState(tabId, "Onefile is already saving this tab", "!").catch(() => undefined),
    ).pipe(Effect.andThen(Effect.fail(new SaveInProgressError(tabId))));
  }
  const saveId = `${tabId}-${deps.nowMs()}`;
  inFlight.set(tabId, saveId);
  const release = Effect.sync(() => {
    if (inFlight.get(tabId) === saveId) inFlight.delete(tabId);
  });
  return Effect.gen(function* () {
  yield* Effect.tryPromise({
      try: () => deps.setActionState(tabId, "Onefile is saving…", "…"),
      catch: (error) => classifyCaptureFailure(tabId, tab.url, error),
    });
    const rawPayload = yield* Effect.tryPromise({
      try: () => deps.executeCapture(tabId, saveId),
      catch: (error) => classifyCaptureFailure(tabId, tab.url, error),
    });
    const payload: CapturePayload = yield* Effect.try({
      try: () => Schema.decodeUnknownSync(CapturePayloadSchema)(rawPayload),
      catch: (error) =>
        new CaptureFailedError(tabId, "invalid-payload", "Capture returned a bad payload.", error),
    });
    const loaderSource = yield* Effect.tryPromise({
      try: () => deps.loadLoaderSource(),
      catch: (error) => new ArchiveBuildError("Could not load the archive viewer.", error),
    });
    let completedResources = 0;
    const totalResources = payload.resources.length;
    const fetched = yield* Effect.forEach(
      payload.resources,
      (reference, index) =>
        Effect.tryPromise({
          try: () => deps.fetchResource(reference.url, payload.pageUrl),
          catch: (error) => error,
          }).pipe(
            Effect.map((value) => ({ index, url: reference.url, kind: reference.kind, fetched: true as const, value })),
            Effect.catch((error: unknown) => Effect.succeed({ index, url: reference.url, kind: reference.kind, fetched: false as const, value: error })),
            Effect.tap(() => {
              completedResources += 1;
              if (totalResources === 0) return Effect.void;
              const percent = Math.floor((completedResources / totalResources) * 100);
              return Effect.promise(() =>
                deps.setActionState(
                  tabId,
                  `Onefile is saving… (${completedResources}/${totalResources})`,
                  `${percent}%`,
                ).catch(() => undefined),
              );
            }),
          ),
        { concurrency: capturePolicy.resourceFetchConcurrency },
      );
      let pageHtml = payload.pageHtml;
      const zipResources: PolyglotResource[] = [],
        unresolved: { url: string; reason: string }[] = [...payload.unresolved];
      for (const outcome of fetched) {
        const isScript = outcome.kind === "script",
          token = new RegExp(`${resourceTokenPrefix}${outcome.index}(?!\\d)`, "gu");
        if (!outcome.fetched) {
          if (!isScript) pageHtml = pageHtml.replace(token, missingResourceToken);
          const reason = outcome.value instanceof Error ? outcome.value.message : String(outcome.value);
          unresolved.push({ url: outcome.url, reason });
          continue;
        }
        if (isScript) {
          const name = originPathName(outcome.url);
          if (name === null) {
            unresolved.push({ url: outcome.url, reason: "unsupported script path" });
            continue;
          }
          zipResources.push({ name, mime: outcome.value.mime, data: outcome.value.data });
          continue;
        }
        const name = resourceEntryName(outcome.index, outcome.url, outcome.value.mime);
        pageHtml = pageHtml.replace(token, () => name);
        zipResources.push({ name, mime: outcome.value.mime, data: outcome.value.data });
      }

      const textDecoder = new TextDecoder(),
        archivedPaths = new Set(zipResources.map((resource) => resource.name)),
        moduleClosure: { url: string; data: Uint8Array; mime: string }[] = [];
      for (const outcome of fetched) {
        if (outcome.kind === "script" && outcome.fetched) {
          moduleClosure.push({ url: outcome.url, data: outcome.value.data, mime: outcome.value.mime });
        }
      }
      let walked = 0;
      while (moduleClosure.length > 0) {
        const current = moduleClosure.pop();
        walked += 1;
        if (walked > 256) {
          unresolved.push({ url: current?.url ?? "", reason: "module dependency limit exceeded" });
          break;
        }
        if (!current) break;
        for (const specifier of collectModuleSpecifiers(textDecoder.decode(current.data))) {
          let resolved: URL;
          try {
            resolved = new URL(specifier, current.url);
          } catch {
            unresolved.push({ url: specifier, reason: "unresolvable module specifier" });
            continue;
          }
          if (resolved.origin !== new URL(current.url).origin) continue;
          const name = originPathName(resolved.href);
          if (name === null) {
            unresolved.push({ url: resolved.href, reason: "unsupported module path" });
            continue;
          }
          if (archivedPaths.has(name)) continue;
          const fetchedDep = yield* Effect.tryPromise({
            try: () => deps.fetchResource(resolved.href, payload.pageUrl),
            catch: (error) => error,
          }).pipe(
            Effect.map((value) => ({ fetched: true as const, value })),
            Effect.catch((error: unknown) => Effect.succeed({ fetched: false as const, error })),
          );
          if (!fetchedDep.fetched) {
            const reason = fetchedDep.error instanceof Error ? fetchedDep.error.message : String(fetchedDep.error);
            unresolved.push({ url: resolved.href, reason });
            continue;
          }
          archivedPaths.add(name);
          zipResources.push({ name, mime: fetchedDep.value.mime, data: fetchedDep.value.data });
          moduleClosure.push({ url: resolved.href, data: fetchedDep.value.data, mime: fetchedDep.value.mime });
        }
      }
      const archive = yield* Effect.tryPromise({
        try: async () => {
          const request = {
            pageHtml,
            loaderSource,
            resources: zipResources,
            sourceUrl: payload.pageUrl,
            capturedAtMs: payload.capturedAtMs,
            unresolved,
          };
          return deps.archiveKind === "portable" ? await buildInlinePolyglot(request) : await buildPolyglot(request);
        },
        catch: (error) => new ArchiveBuildError("Could not assemble the archive bytes.", error),
      });
      const filename = buildArchiveFilename(
        payload.title || tab.title || "",
        new Date(payload.capturedAtMs),
        deps.archiveKind === "portable" ? "portable" : "appended",
      ),
        downloadId = yield* downloadArchive(
          { downloadBlob: (blob, name) => deps.downloadBlob(blob, name) },
          { filename, bytes: archive.fileBytes },
        );
      const degraded = unresolved.length > 0;
      yield* Effect.tryPromise({
        try: () =>
          deps.setActionState(
            tabId,
            degraded ? `Onefile saved with ${unresolved.length} missing file(s)` : `Onefile saved ${filename}`,
            degraded ? "!" : "",
          ),
        catch: (error) => classifyCaptureFailure(tabId, tab.url, error),
      });
      return { filename, downloadId, missingCount: unresolved.length, degraded };
  }).pipe(
    Effect.tapError((error) =>
      Effect.sync(() => {
        deps.log("Onefile save failed:", error);
        deps.setActionState(tabId, failureTitle(error), "!").catch(() => undefined);
      }),
    ),
    Effect.ensuring(release),
  );
}
