import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResearchStore } from "./store.ts";
import type { ResearchPost, Vendor } from "./types.ts";

function safeHttpUrl(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

const STYLE = `
:root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
body { margin: 0; padding: 24px; background: #111318; color: #ececf1; }
header { position: sticky; top: 0; z-index: 2; background: #111318ee; padding: 0 0 16px; border-bottom: 1px solid #2c3038; }
h1 { font-size: 22px; margin: 0 0 8px; }
p.meta { color: #9aa0ac; margin: 0 0 12px; }
input { width: min(520px, 100%); padding: 10px 12px; border-radius: 8px; border: 1px solid #333844; background: #1b1e25; color: inherit; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; margin-top: 16px; }
figure { margin: 0; position: relative; background: #1b1e25; border-radius: 8px; overflow: hidden; aspect-ratio: 3 / 4; }
figure img { width: 100%; height: 100%; object-fit: cover; display: block; }
figcaption { position: absolute; inset: auto 0 0 0; padding: 8px; font-size: 12px; background: linear-gradient(transparent, #000c); opacity: 0; transition: opacity .15s; }
figure:hover figcaption { opacity: 1; }
a { color: #9fc4ff; text-decoration: none; }
table { border-collapse: collapse; width: 100%; margin-top: 16px; font-size: 14px; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #2c3038; vertical-align: top; }
th { color: #9aa0ac; }
.bio { color: #b9bec8; max-width: 520px; }
`;

function imageFiles(store: ResearchStore, post: ResearchPost): string[] {
  const files: string[] = [];
  for (let index = 0; index < post.images.length; index++) {
    const name = index === 0 ? post.shortcode + ".jpg" : post.shortcode + "_" + (index + 1) + ".jpg";
    if (existsSync(join(store.mediaDirectory, name))) files.push(name);
  }
  return files;
}

export function renderSite(store: ResearchStore, posts: readonly ResearchPost[], vendors: readonly Vendor[]): { readonly indexPath: string; readonly vendorsPath: string } {
  const available = posts.map((post) => ({ post, files: imageFiles(store, post) })).filter((entry) => entry.files.length > 0);
  const cards = available.flatMap(({ post, files }) => files.map((file, index) => {
    const caption = post.caption === null ? "" : escapeHtml(post.caption.replace(/\s+/gu, " ").slice(0, 160));
    const author = escapeHtml(post.author.fullName ?? post.author.username);
    const search = escapeHtml([author, post.author.username, caption, ...post.hashtags].join(" ").replace(/"/gu, ""));
    return `<figure data-search="${search}"><img loading="lazy" src="photos/${escapeHtml(file)}" alt="${escapeHtml(author)} — Oedo Antique Market"><figcaption>${index > 0 ? `<span>${index + 1}/${files.length}</span> · ` : ""}<a href="https://www.instagram.com/p/${encodeURIComponent(post.shortcode)}/" target="_blank" rel="noopener">@${escapeHtml(post.author.username)}</a> ${caption}</figcaption></figure>`;
  })).join("\n");

  const rows = vendors.map((vendor, index) => {
    const details = vendor.details;
    const website = safeHttpUrl(details?.externalUrl);
    const site = website === null
      ? ""
      : `<a href="${escapeHtml(website)}" target="_blank" rel="noopener noreferrer">${escapeHtml(website)}</a>`;
    const bio = escapeHtml((details?.biography ?? "").replace(/\s+/gu, " ").slice(0, 260));
    const category = escapeHtml(details?.category ?? "");
    const followers = details === null || details.followerCount === 0 ? "" : details.followerCount.toLocaleString("en-US");
    return `<tr><td>${index + 1}</td><td><a href="https://www.instagram.com/${encodeURIComponent(vendor.username)}/" target="_blank" rel="noopener">@${escapeHtml(vendor.username)}</a><div class="bio">${escapeHtml(vendor.fullName ?? "")}</div></td><td>${vendor.score}</td><td>${vendor.postCount}</td><td>${escapeHtml(vendor.booths.join(", "))}</td><td>${category}</td><td>${followers}</td><td>${site}<div class="bio">${bio}</div></td></tr>`;
  }).join("\n");

  const indexHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Oedo Antique Market — photo research</title><style>${STYLE}</style></head><body>
<header><h1>Oedo Antique Market — photo research</h1><p class="meta">${available.length} posts · ${cards === "" ? 0 : (cards.match(/<figure/gu) ?? []).length} photos · <a href="vendors.html">${vendors.length} vendors</a></p><input id="filter" type="search" placeholder="Filter by author, caption or hashtag"></header>
<main class="grid" id="grid">${cards}</main>
<script>
const filter = document.getElementById('filter');
filter.addEventListener('input', () => {
  const needle = filter.value.trim().toLowerCase();
  for (const figure of document.querySelectorAll('#grid figure')) {
    figure.style.display = !needle || figure.dataset.search.toLowerCase().includes(needle) ? '' : 'none';
  }
});
</script></body></html>\n`;

  const vendorsHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Oedo Antique Market — vendors</title><style>${STYLE}</style></head><body>
<header><h1>Oedo Antique Market — vendors &amp; antique shops</h1><p class="meta"><a href="index.html">Photo gallery</a> · ${vendors.length} ranked accounts</p></header>
<table><thead><tr><th>#</th><th>Account</th><th>Score</th><th>Posts</th><th>Stall</th><th>Category</th><th>Followers</th><th>Business details</th></tr></thead><tbody>${rows}</tbody></table>
</body></html>\n`;

  const markdown = [
    "# Oedo Antique Market vendors",
    "",
    "| # | Account | Name | Score | Posts | Stall | Category | Followers | Website |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...vendors.map((vendor, index) => {
      const details = vendor.details;
      const website = safeHttpUrl(details?.externalUrl) ?? "";
      return `| ${index + 1} | @${vendor.username} | ${(vendor.fullName ?? "").replace(/\|/gu, "\\|")} | ${vendor.score} | ${vendor.postCount} | ${vendor.booths.join(", ")} | ${details?.category ?? ""} | ${details?.followerCount ?? ""} | ${website} |`;
    }),
    "",
  ].join("\n");

  const indexPath = join(store.root, "index.html");
  const vendorsPath = join(store.root, "vendors.html");
  const vendorsMarkdownPath = join(store.root, "vendors.md");
  writeFileSync(indexPath, indexHtml);
  writeFileSync(vendorsPath, vendorsHtml);
  writeFileSync(vendorsMarkdownPath, markdown);
  return { indexPath, vendorsPath };
}
