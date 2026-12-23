import { Effect } from "effect";
import { expect, test } from "vitest";
import { createTansuClient } from "../src/client.ts";
import { copyPageImages } from "../src/page-images.ts";
import { type Article, pageItem } from "../src/page.ts";

const page = "https://blog.example.com/post",
  snapshot = { html: "", title: "Tab title", url: `${page}?p=1#part` },
  article: Article = {
    content_markdown: "# Dry [aged] fish\n\nSalt it.",
    title: "Dry [aged] fish",
    author: "A. Cook",
    published: "",
    domain: "example.com",
  };

test("a page becomes one item with its source above the text and no repeated title", () => {
  const item = pageItem(article, snapshot, 5);
  expect(item).toMatchObject({
    source: "web",
    externalId: `${page}?p=1`,
    url: `${page}?p=1`,
    title: "Dry [aged] fish",
    capturedAtMs: 5,
  });
  expect(item.markdown.split("\n\n").slice(1)).toEqual([
    `[Read on example.com](<${page}?p=1>) · A. Cook`,
    "Salt it.\n",
  ]);
  expect(pageItem({ ...article, title: "" }, snapshot, 5).title).toBe("Tab title");
});

function imageServer() {
  const uploads: { type: string; authorization: string | null; text: string }[] = [],
    client = createTansuClient({ origin: "https://notes.example.com", token: "tansu_a" }, async (_input, init = {}) => {
      if (!(init.body instanceof Blob)) throw new Error("expected an image");
      const headers = new Headers(init.headers);
      uploads.push({
        type: headers.get("content-type") ?? "",
        authorization: headers.get("authorization"),
        text: await init.body.text(),
      });
      return Response.json({ mutationId: "m", name: "n", markdown: `![[z-images/${await init.body.text()}]]` }, { status: 201 });
    });
  return { client, uploads };
}

test("copies each picture once as WebP and leaves the ones it cannot copy as links", async () => {
  const { client, uploads } = imageServer(),
    fetched: string[] = [],
    markdown = [
      "![one](/a.png)",
      "![again](https://blog.example.com/a.png)",
      "![ready](b.webp)",
      "![gone](missing.png)",
      "![html](page.png)",
      "![big](big.png)",
    ].join("\n"),
    result = await Effect.runPromise(copyPageImages(client, markdown, page, {
      fetch: async (input) => {
        const name = String(input).replace("https://blog.example.com/", "");
        fetched.push(name);
        if (name === "missing.png") return new Response("", { status: 404 });
        if (name === "page.png") return new Response("<p>", { headers: { "content-type": "text/html" } });
        const body = name === "big.png" ? new Uint8Array(10 * 1024 * 1024 + 1) : name;
        return new Response(body, { headers: { "content-type": name.endsWith("webp") ? "image/webp" : "image/png" } });
      },
      toWebp: async (image) => new Blob([`converted-${await image.text()}`], { type: "image/webp" }),
    }));
  expect(result.split("\n")).toEqual([
    "![[z-images/converted-a.png]]",
    "![[z-images/converted-a.png]]",
    "![[z-images/b.webp]]",
    "![gone](<https://blog.example.com/missing.png>)",
    "![html](<https://blog.example.com/page.png>)",
    "![big](<https://blog.example.com/big.png>)",
  ]);
  expect(fetched).toHaveLength(5);
  expect(uploads.map(({ text }) => text).sort()).toEqual(["b.webp", "converted-a.png"]);
  for (const { type, authorization } of uploads) {
    expect({ type, authorization }).toEqual({ type: "image/webp", authorization: "Bearer tansu_a" });
  }
});

test("a picture that links to its own full-size copy becomes one embed", async () => {
  const original = "https%3A%2F%2Fmedia.example.com%2Fp.png",
    shown = `https://substackcdn.com/image/fetch/w_100/${original}`,
    linked = `https://substackcdn.com/image/fetch/w_900/${original}`,
    dependencies = {
      fetch: async () => new Response("p", { headers: { "content-type": "image/webp" } }),
      toWebp: async (image: Blob) => image,
    },
    copy = (markdown: string) =>
      Effect.runPromise(copyPageImages(imageServer().client, markdown, page, dependencies));
  expect(await copy(`[![p](${shown})](${linked})`)).toBe("![[z-images/p]]");
  expect(await copy(`[![p](${shown})](https://elsewhere.example.com/)`)).toBe(
    "[![[z-images/p]]](https://elsewhere.example.com/)",
  );
});
