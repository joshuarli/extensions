import { describe, expect, it } from "vitest";
import {
  finishXThreadProgress,
  formatOnefileProgressTitle,
  readXThreadProgress,
  startXThreadProgress,
  updateXThreadProgress,
} from "../src/thread-progress.ts";

describe("x thread progress", () => {
  it("tracks phases until finished", () => {
    startXThreadProgress(3, "99", "X thread: starting…");
    updateXThreadProgress(3, "X thread: reading conversation…");
    expect(readXThreadProgress(3)).toMatchObject({
      active: true,
      title: "X thread: reading conversation…",
    });
    finishXThreadProgress(3, "X thread saved: file.u.zip.html", { filename: "file.u.zip.html" });
    expect(readXThreadProgress(3)).toMatchObject({
      active: false,
      filename: "file.u.zip.html",
    });
  });

  it("relabels onefile save progress for the popup", () => {
    expect(formatOnefileProgressTitle("Onefile is saving… (2/5)")).toBe(
      "X thread: downloading images (2/5)…",
    );
  });
});