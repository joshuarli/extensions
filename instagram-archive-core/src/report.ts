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
  saved: string[];
  pages: number;
  posts: Record<string, { shortid: string; media: MediaObservation[] }>;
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
    add(scope, "missing", expected.filter((id) => !observed.includes(id)), []);
    add(scope, "extra", [], observed.filter((id) => !expected.includes(id)));
    add(scope, "scan order", expected, observed);
  }
  add("profile", "pages", reference.pages, actual.pages, reference.pages > 0 && actual.pages > 0);
  for (const id of sample) {
    const left = reference.posts[id];
    const right = actual.posts[id];
    add(id, "post identity", left?.shortid ?? null, right?.shortid ?? null, Boolean(left && right));
    add(id, "profile membership", reference.profile.includes(id), actual.profile.includes(id));
    add(id, "saved membership", reference.saved.includes(id), actual.saved.includes(id));
    add(id, "media count", left?.media.length ?? null, right?.media.length ?? null, Boolean(left && right));
    const leftIdentity = left?.media.map((item) => item.identity) ?? [];
    const rightIdentity = right?.media.map((item) => item.identity) ?? [];
    add(id, "carousel order", leftIdentity.map((_, index) => index + 1), rightIdentity.map((identity) => identity === null ? 0 : leftIdentity.indexOf(identity) + 1), Boolean(left && right && leftIdentity.every(Boolean) && rightIdentity.every(Boolean)));
    const count = Math.max(left?.media.length ?? 0, right?.media.length ?? 0);
    for (let index = 0; index < count; index++) {
      const a = left?.media[index];
      const b = right?.media[index];
      const subject = `${id} #${index + 1}`;
      add(subject, "media type", a?.kind ?? null, b?.kind ?? null, Boolean(a && b));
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

export function renderReport(report: ReturnType<typeof compareArchives>, stopReason?: string): string {
  const safe = (value: string) => value.replaceAll("|", "\\|").replaceAll("\n", " ");
  const lines = ["# Instagram acquisition parity", "", `Verdict: **${stopReason ? "fail" : report.verdict}**`, ""];
  if (stopReason) lines.push(`Stopped: ${safe(stopReason)}`, "");
  lines.push("| Subject | Field | Python reference | TypeScript | Result |", "| --- | --- | --- | --- | --- |");
  for (const row of report.rows) lines.push(`| ${safe(row.subject)} | ${safe(row.field)} | ${safe(row.reference)} | ${safe(row.actual)} | ${row.result} |`);
  return `${lines.join("\n")}\n`;
}
