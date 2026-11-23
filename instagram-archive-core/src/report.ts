export interface MediaObservation {
  kind: "image" | "video";
  identity: string | null;
  width: number;
  height: number;
  audio: boolean;
  duration: number | null;
}
export interface Archive {
  profile: string[];
  profiles?: Record<string, { ids: string[]; pages: number; complete: boolean }>;
  saved: string[];
  pages: number;
  profileComplete?: boolean;
  savedComplete?: boolean;
  posts: Record<string, { shortid: string; username?: string | null; media: Array<MediaObservation | null> }>;
}
export interface DifferenceRow {
  subject: string;
  field: string;
  reference: string;
  actual: string;
  result: "same" | "different" | "unverified";
}

export function compareArchives(sample: string[], reference: Archive, actual: Archive): { verdict: "pass" | "fail"; rows: DifferenceRow[] } {
  const rows: DifferenceRow[] = [];
  const add = (subject: string, field: string, left: unknown, right: unknown, known = true) => {
    const ref = JSON.stringify(left);
    const got = JSON.stringify(right);
    rows.push({ subject, field, reference: ref ?? "unknown", actual: got ?? "unknown", result: !known ? "unverified" : ref === got ? "same" : "different" });
  };
  for (const scope of ["profile", "saved"] as const) {
    const expected = reference[scope];
    const observed = actual[scope];
    const complete = scope === "profile" ? actual.profileComplete !== false : actual.savedComplete !== false;
    add(scope, "missing", expected.filter((id) => !observed.includes(id)), [], complete);
    add(scope, "extra", [], observed.filter((id) => !expected.includes(id)), complete);
    add(scope, "scan order", expected, observed, complete);
  }
  if (reference.profiles) {
    for (const [name, expected] of Object.entries(reference.profiles)) {
      const observed = actual.profiles?.[name];
      add(`profile ${name}`, "missing", expected.ids.filter((id) => !observed?.ids.includes(id)), [], Boolean(observed?.complete));
      add(`profile ${name}`, "extra", [], observed?.ids.filter((id) => !expected.ids.includes(id)) ?? [], Boolean(observed?.complete));
      add(`profile ${name}`, "scan order", expected.ids, observed?.ids ?? [], Boolean(observed?.complete));
      for (const id of sample) add(id, `profile ${name} membership`, expected.ids.includes(id), observed?.ids.includes(id) ?? false, Boolean(observed?.complete));
    }
  }
  add("profile", "multiple pages", true, actual.pages > 1, actual.profileComplete !== false);
  if (reference.pages > 0) add("profile", "pages", reference.pages, actual.pages, actual.profileComplete !== false);
  for (const id of sample) {
    const left = reference.posts[id];
    const right = actual.posts[id];
    add(id, "post identity", left?.shortid ?? null, right?.shortid ?? null, Boolean(left && right));
    add(id, "username", left?.username ?? null, right?.username ?? null, Boolean(left && right && left.username != null && right.username != null));
    add(id, "profile membership", reference.profile.includes(id), actual.profile.includes(id), actual.profileComplete !== false);
    add(id, "saved membership", reference.saved.includes(id), actual.saved.includes(id), actual.savedComplete !== false);
    add(id, "media count", left?.media.length ?? null, right?.media.length ?? null, Boolean(left && right));
    const leftIdentity = left?.media.map((item) => item?.identity ?? null) ?? [];
    const rightIdentity = right?.media.map((item) => item?.identity ?? null) ?? [];
    const available = leftIdentity.map((identity, index) => ({ identity, index: index + 1 }));
    const order = rightIdentity.map((identity) => {
      const position = available.findIndex((item) => identity !== null && item.identity === identity);
      return position < 0 ? 0 : available.splice(position, 1)[0]?.index ?? 0;
    });
    add(id, "carousel order", leftIdentity.map((_, index) => index + 1), order, Boolean(left && right && leftIdentity.every(Boolean) && rightIdentity.every(Boolean) && order.every((position) => position > 0)));
    const count = Math.max(left?.media.length ?? 0, right?.media.length ?? 0);
    if (!count && (!left || !right)) {
      for (const field of ["media type", "image dimensions", "video dimensions", "audio presence", "duration"]) add(id, field, null, null, false);
    }
    for (let index = 0; index < count; index++) {
      const a = left?.media[index];
      const b = right?.media[index];
      const subject = `${id} #${index + 1}`;
      add(subject, "media type", a?.kind ?? null, b?.kind ?? null, Boolean(a && b));
      if (!a || !b) {
        for (const kind of ["image", "video"] as const) add(subject, `${kind} dimensions`, a?.kind === kind ? [a.width, a.height] : null, b?.kind === kind ? [b.width, b.height] : null, false);
        add(subject, "audio presence", a?.audio ?? null, b?.audio ?? null, false);
        add(subject, "duration", a?.duration ?? null, b?.duration ?? null, false);
        continue;
      }
      for (const kind of ["image", "video"] as const) {
        if (a?.kind === kind || b?.kind === kind) add(subject, `${kind} dimensions`, a?.kind === kind ? [a.width, a.height] : null, b?.kind === kind ? [b.width, b.height] : null, Boolean(a && b));
      }
      if (a?.kind === "video" || b?.kind === "video") {
        add(subject, "audio presence", a?.audio ?? null, b?.audio ?? null, Boolean(a && b));
        add(subject, "duration", a?.duration ?? null, b?.duration ?? null, Boolean(a && b && a.duration !== null && b.duration !== null));
      }
    }
  }
  return { verdict: rows.every((row) => row.result === "same") ? "pass" : "fail", rows };
}

export function renderReport(report: ReturnType<typeof compareArchives>, stopReason?: string, scans?: { pages: number; savedScrolls: number }): string {
  const safe = (value: string) => value.replaceAll("|", "\\|").replaceAll("\n", " ");
  const lines = ["# Instagram acquisition parity", "", `Verdict: **${stopReason ? "fail" : report.verdict}**`, ""];
  if (stopReason) lines.push(`Stopped: ${safe(stopReason)}`, "");
  if (scans) lines.push(`Profile pages: ${scans.pages}. Saved grid reads: ${scans.savedScrolls}.`, "");
  lines.push("| Subject | Field | Python reference | TypeScript | Result |", "| --- | --- | --- | --- | --- |");
  for (const row of report.rows) lines.push(`| ${safe(row.subject)} | ${safe(row.field)} | ${safe(row.reference)} | ${safe(row.actual)} | ${row.result} |`);
  return `${lines.join("\n")}\n`;
}
