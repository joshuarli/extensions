import { renderThreadMarkdown } from "./thread-markdown.ts";
import type { RawBookmark } from "./parser.ts";

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function imageUrlsInMarkdown(markdown: string): string[] {
  const urls: string[] = [];
  const open = "](<";
  for (const line of markdown.split("\n")) {
    if (!line.includes("![")) continue;
    const start = line.indexOf(open);
    if (start < 0) continue;
    const end = line.indexOf(">)", start);
    if (end < 0) continue;
    const url = line.slice(start + open.length, end);
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

export function threadArchiveTitle(posts: readonly RawBookmark[]): string {
  const markdown = renderThreadMarkdown(posts);
  const heading = /^# (.+)$/mu.exec(markdown)?.[1];
  if (heading) return `X thread — ${heading}`;
  const id = posts[0]?.tweet_id;
  return id ? `X thread ${id}` : "X thread";
}

export function markdownToHtmlBody(
  markdown: string,
  imageHref: (url: string) => string = (url) => url,
): string {
  const lines = markdown.split("\n");
  const chunks: string[] = [];
  let paragraph: string[] = [];
  function flushParagraph(): void {
    if (paragraph.length === 0) return;
    chunks.push(`<p>${escapeHtml(paragraph.join("\n")).replaceAll("\n", "<br>")}</p>`);
    paragraph = [];
  }
  for (const line of lines) {
    const heading = /^(#{1,6}) (.*)$/u.exec(line);
    if (heading) {
      flushParagraph();
      const level = heading[1]!.length;
      chunks.push(`<h${level}>${escapeHtml(heading[2] ?? "")}</h${level}>`);
      continue;
    }
    const image = /^!\[([^\]]*)\]\(<([^>]+)>\)$/u.exec(line.trim());
    if (image) {
      flushParagraph();
      const alt = escapeHtml(image[1] ?? "");
      const src = escapeHtml(imageHref(image[2] ?? ""));
      chunks.push(`<figure class="media"><img src="${src}" alt="${alt}" loading="lazy" /></figure>`);
      continue;
    }
    if (line.startsWith("> ")) {
      flushParagraph();
      chunks.push(`<blockquote>${escapeHtml(line.slice(2))}</blockquote>`);
      continue;
    }
    if (line.trim() === "") {
      flushParagraph();
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();
  return chunks.join("\n");
}

export function buildThreadPageHtml(
  posts: readonly RawBookmark[],
  sourceUrl: string,
  capturedAtIso: string,
  imageHref: (url: string) => string = (url) => url,
): { readonly markdown: string; readonly html: string; readonly imageUrls: string[] } {
  const markdown = renderThreadMarkdown(posts);
  const body = markdownToHtmlBody(markdown, imageHref);
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>X thread archive</title>
  <style>
    :root { color-scheme: dark light; --bg:#000; --text:#e7e9ea; --muted:#71767b; --accent:#1d9bf0; --border:#2f3336; }
  body { margin:0; background:var(--bg); color:var(--text); font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
  main { max-width:680px; margin:0 auto; padding:24px 16px 48px; }
  header { border-bottom:1px solid var(--border); margin-bottom:24px; padding-bottom:12px; }
  header p { color:var(--muted); margin:4px 0 0; font-size:14px; }
  h1,h2,h3 { line-height:1.25; margin:1.4em 0 .6em; }
  h1 { font-size:1.6rem; margin-top:0; }
  h2 { font-size:1.15rem; color:var(--muted); font-weight:600; }
  p, blockquote { margin:.8em 0; }
  blockquote { border-left:3px solid var(--border); color:var(--muted); margin-left:0; padding-left:12px; }
  figure.media { margin:12px 0; }
  img { display:block; max-width:100%; height:auto; border-radius:12px; border:1px solid var(--border); }
  a { color:var(--accent); }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>X thread archive</h1>
      <p>Source: <a href="${escapeHtml(sourceUrl)}" rel="noreferrer">${escapeHtml(sourceUrl)}</a><br>
      Captured: ${escapeHtml(capturedAtIso)}</p>
    </header>
    <article class="thread">${body}</article>
  </main>
  <script id="x-thread-markdown" type="text/plain">${escapeHtml(markdown)}</script>
</body>
</html>`;
  return { markdown, html, imageUrls: imageUrlsInMarkdown(markdown) };
}