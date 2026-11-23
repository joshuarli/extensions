import { AcquisitionFailure } from "./parser.ts";

export function capturedProfileQuery(body: string): { docId: string; variables: Record<string, unknown> } {
  const form = new URLSearchParams(body);
  const docId = form.get("doc_id");
  let variables: unknown;
  try { variables = JSON.parse(form.get("variables") ?? ""); } catch { throw new AcquisitionFailure("unrecognized profile query"); }
  if (!docId || !variables || typeof variables !== "object" || Array.isArray(variables)) throw new AcquisitionFailure("unrecognized profile query");
  return { docId, variables: variables as Record<string, unknown> };
}

export function profileReplayVariables(variables: Record<string, unknown>, username: string, after: string | null): Record<string, unknown> {
  const result: Record<string, unknown> = { ...variables, username };
  delete result["after"];
  delete result["before"];
  if (after) result["after"] = after;
  return result;
}

export async function replayProfileQuery({ docId, variables }: { docId: string; variables: Record<string, unknown> }): Promise<{ status: number; url: string; text: string }> {
  const token = (name: string) => {
    try {
      const value = (globalThis as unknown as { require: (name: string) => { token?: string } }).require(name);
      return value && typeof value === "object" ? value.token || null : null;
    } catch { return null; }
  };
  const dtsg = token("DTSGInitData");
  const lsd = token("LSD");
  const csrf = (document.cookie.match(/(?:^|; )csrftoken=([^;]*)/) ?? [])[1] ?? null;
  if (!dtsg || !lsd || !csrf) return { status: 0, url: location.href, text: "" };
  const body = new URLSearchParams({ doc_id: docId, variables: JSON.stringify(variables), fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "PolarisProfilePostsQuery", server_timestamps: "true", fb_dtsg: dtsg, lsd });
  const response = await fetch("/api/graphql", { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-CSRFToken": csrf, "X-FB-Friendly-Name": "PolarisProfilePostsQuery", "X-FB-LSD": lsd, "X-IG-App-ID": "936619743392459", "X-ASBD-ID": "359341" }, body });
  return { status: response.status, url: response.url, text: await response.text() };
}
