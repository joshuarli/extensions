import { describe, expect, it } from "vitest";
import { canonicalizeJson } from "../src/hash.ts";
import { mergeRecord, splitRecord } from "../src/nodes.ts";

function node(id: string, parent: string | null, text: string): Record<string, unknown> {
  return {
    id,
    parent,
    children: [],
    message: {
      id,
      author: { role: id === "root" ? "system" : "user" },
      content: { content_type: "text", parts: [text] },
      create_time: 1000,
    },
  };
}

function conversation(extraText: string): Record<string, unknown> {
  return {
    title: "Test conversation",
    current_node: "n2",
    mapping: {
      root: node("root", null, "system prompt"),
      n1: node("n1", "root", "hello"),
      n2: node("n2", "n1", extraText),
    },
  };
}

describe("content-addressed conversation nodes", () => {
  it("shares unchanged nodes between versions and preserves branches", async () => {
    const first = conversation("first answer");
    const second = conversation("second answer, edited");
    const splitA = await splitRecord(first);
    const splitB = await splitRecord(second);
    const store = new Map<string, unknown>();
    for (const entry of [...splitA.nodes, ...splitB.nodes]) store.set(entry.hash, entry.node);
    expect(store.size).toBe(4);
    expect(splitA.nodes.map((entry) => entry.hash)).toEqual([
      splitB.nodes[0]!.hash,
      splitB.nodes[1]!.hash,
      expect.not.stringContaining(splitB.nodes[2]!.hash),
    ]);
    expect(mergeRecord(splitA.version, store)).toEqual(first);
    expect(mergeRecord(splitB.version, store)).toEqual(second);
  });

  it("preserves non-mapping fields exactly", async () => {
    const record = { ...conversation("answer"), gizmo_id: null, is_archived: false, custom: { z: 1, a: 2 } };
    const { version } = await splitRecord(record);
    expect(version.extra).toEqual({ title: "Test conversation", gizmo_id: null, is_archived: false, custom: { z: 1, a: 2 } });
    expect(version.currentNode).toBe("n2");
  });

  it("rejects records without a mapping", async () => {
    await expect(splitRecord({ title: "nope" })).rejects.toThrow(/no mapping/);
  });

  it("is stable under key reordering", async () => {
    const reordered = {
      mapping: {
        n2: node("n2", "n1", "answer"),
        root: node("root", null, "system prompt"),
        n1: node("n1", "root", "hello"),
      },
      current_node: "n2",
      title: "Test conversation",
    };
    const split = await splitRecord(reordered);
    const store = new Map(split.nodes.map((entry) => [entry.hash, entry.node]));
    expect(JSON.stringify(canonicalizeJson(mergeRecord(split.version, store)))).toBe(
      JSON.stringify(canonicalizeJson(reordered)),
    );
  });
});
