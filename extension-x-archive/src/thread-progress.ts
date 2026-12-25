export interface XThreadProgressSnapshot {
  readonly active: boolean;
  readonly title: string;
  readonly error?: string | undefined;
  readonly filename?: string | undefined;
}

interface XThreadProgressState extends XThreadProgressSnapshot {
  readonly tweetId: string;
}

const progressByTab = new Map<number, XThreadProgressState>();

export function startXThreadProgress(tabId: number, tweetId: string, title: string): void {
  progressByTab.set(tabId, { active: true, tweetId, title });
}

export function updateXThreadProgress(tabId: number, title: string): void {
  const current = progressByTab.get(tabId);
  if (!current?.active) return;
  progressByTab.set(tabId, { ...current, title });
}

export function finishXThreadProgress(
  tabId: number,
  title: string,
  options?: { readonly error?: string; readonly filename?: string },
): void {
  const current = progressByTab.get(tabId);
  progressByTab.set(tabId, {
    active: false,
    tweetId: current?.tweetId ?? "",
    title,
    error: options?.error,
    filename: options?.filename,
  });
}

export function readXThreadProgress(tabId: number): XThreadProgressSnapshot {
  const current = progressByTab.get(tabId);
  if (!current) {
    return { active: false, title: "No X thread archive is running for this tab." };
  }
  return {
    active: current.active,
    title: current.title,
    error: current.error,
    filename: current.filename,
  };
}

export function formatOnefileProgressTitle(title: string): string {
  const images = /^Onefile is saving… \((\d+)\/(\d+)\)$/u.exec(title);
  if (images) {
    return `X thread: downloading images (${images[1]}/${images[2]})…`;
  }
  if (title === "Onefile is saving…") {
    return "X thread: assembling the Onefile archive…";
  }
  if (title === "Onefile could not build the archive") {
    return "X thread: could not build the archive file";
  }
  if (title === "Onefile download failed") {
    return "X thread: download failed";
  }
  if (title.startsWith("Onefile saved ")) {
    return title.replace(/^Onefile saved/u, "X thread saved");
  }
  if (title.startsWith("Onefile saved with ")) {
    return title.replace(/^Onefile saved/u, "X thread saved");
  }
  return title;
}