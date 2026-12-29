import { describe, expect, it } from "vitest";
import { explainOutput } from "../reference/macos/notes-app.ts";

describe("what osascript reports", () => {
  it("explains a missing permission and shows any other message", () => {
    expect(explainOutput("execution error: Error: Error: Not authorized to send Apple events to Notes. (-1743)")).toContain("Automation");
    expect(explainOutput("execution error: Error: Error: Can't get object. (-1728)")).toContain("Can't get object.");
  });
});
