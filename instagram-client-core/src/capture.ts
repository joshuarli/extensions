import type { ObservedRequest } from "./browser.ts";
import { InstagramRequestFailure } from "./failures.ts";
import { PROFILE_QUERY_NAME, TAGGED_QUERY_NAME } from "./operations.ts";
import { classifyPage } from "./session.ts";

export interface ProfilePostsQuery {
  readonly docId: string;
  readonly variables: Record<string, unknown>;
}

export interface ProfileSession {
  readonly username: string;
  readonly query: ProfilePostsQuery;
}

function stopped(signal: AbortSignal): void {
  if (signal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "profile.posts");
}

async function wait(ms: number, signal: AbortSignal): Promise<void> {
  stopped(signal);
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => { clearTimeout(timer); reject(new InstagramRequestFailure("stopped", "Stopped by user.", "profile.posts")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function parseQuery(body: string): ProfilePostsQuery {
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(body);
  } catch {
    throw new InstagramRequestFailure("unrecognized", "Query body was not form encoded.", "profile.posts");
  }
  const docId = form.get("doc_id");
  const raw = form.get("variables");
  if (docId === null || docId === "" || raw === null || raw === "") {
    throw new InstagramRequestFailure("unrecognized", "Query was missing doc_id or variables.", "profile.posts");
  }
  let variables: unknown;
  try {
    variables = JSON.parse(raw);
  } catch {
    throw new InstagramRequestFailure("unrecognized", "Query variables were not JSON.", "profile.posts");
  }
  if (variables === null || typeof variables !== "object" || Array.isArray(variables)) {
    throw new InstagramRequestFailure("unrecognized", "Query variables were not an object.", "profile.posts");
  }
  const copy = { ...(variables as Record<string, unknown>) };
  delete copy["after"];
  delete copy["before"];
  return { docId, variables: copy };
}

export interface CaptureDependencies {
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  pageText(signal?: AbortSignal): Promise<string>;
  onRequest(listener: (request: ObservedRequest) => void): () => void;
}

async function captureQuery(
  deps: CaptureDependencies,
  url: string,
  friendly: string,
  username: string,
  operation: string,
  signal: AbortSignal,
): Promise<ProfileSession> {
  const deadline = Date.now() + 20_000;
  let body: string | undefined;
  const stop = deps.onRequest((request) => {
    if (request.method.toUpperCase() !== "POST") return;
    const post = request.postData;
    if (post === undefined || !post.includes(friendly)) return;
    if (new URLSearchParams(post).get("fb_api_req_friendly_name") === friendly) body = post;
  });
  try {
    stopped(signal);
    await deps.navigate(url, signal);
    while (body === undefined && Date.now() < deadline) {
      stopped(signal);
      const text = await deps.pageText(signal).catch(() => "");
      classifyPage(url, text, operation);
      await wait(250, signal);
    }
    if (body === undefined) {
      const text = await deps.pageText(signal).catch(() => "");
      classifyPage(url, text, operation);
      throw new InstagramRequestFailure("unrecognized", "The page did not issue " + friendly + ".", operation);
    }
    return { username, query: parseQuery(body) };
  } finally {
    stop();
  }
}

export function captureProfileQuery(
  deps: CaptureDependencies,
  username: string,
  signal: AbortSignal,
): Promise<ProfileSession> {
  return captureQuery(deps, "https://www.instagram.com/" + encodeURIComponent(username) + "/", PROFILE_QUERY_NAME, username, "profile.posts", signal);
}

export function captureTaggedQuery(
  deps: CaptureDependencies,
  username: string,
  signal: AbortSignal,
): Promise<ProfileSession> {
  return captureQuery(deps, "https://www.instagram.com/" + encodeURIComponent(username) + "/tagged/", TAGGED_QUERY_NAME, username, "profile.tagged", signal);
}

export function queryBody(session: ProfileSession, cursor: string | null): string {
  const variables: Record<string, unknown> = { ...session.query.variables, username: session.username };
  delete variables["after"];
  delete variables["before"];
  if (cursor !== null) variables["after"] = cursor;
  const form = new URLSearchParams({
    doc_id: session.query.docId,
    variables: JSON.stringify(variables),
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: PROFILE_QUERY_NAME,
    server_timestamps: "true",
  });
  return form.toString();
}
