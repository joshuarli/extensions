export const THREAD_CSS = `
:root { color-scheme: light dark; --bg: #fff; --text: #14171a; --muted: #6a737d; --line: #dfe3e7; --fill: #eef0f2; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #000; --text: #e6e8ea; --muted: #858d95; --line: #2b3035; --fill: #202428; }
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: clamp(28px, 8vh, 88px) 20px 64px; background: var(--bg); color: var(--text);
  font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased; -webkit-text-size-adjust: 100%;
}
.thread, footer { max-width: 676px; margin: 0 auto; }
a { color: inherit; text-decoration-color: var(--muted); text-decoration-thickness: 1px; text-underline-offset: 3px; }
a:hover { text-decoration-color: currentColor; }
a:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; border-radius: 2px; }

.post { display: grid; grid-template-columns: 40px minmax(0, 1fr); column-gap: 16px; margin-top: 40px; scroll-margin-top: 24px; }
.post.opening { margin-top: 0; }
.post.continued { margin-top: 20px; }
.post:target > .content { box-shadow: -10px 0 0 -8px var(--text); }
.avatar {
  grid-row: span 2; width: 40px; height: 40px; border-radius: 50%; object-fit: cover;
  background: var(--fill); display: grid; place-items: center; font-weight: 600; color: var(--muted);
}
.content { grid-column: 2; min-width: 0; }
.content > * + *, blockquote > * + * { margin-top: 14px; }

header { display: flex; align-items: baseline; gap: 8px; min-width: 0; font-size: 15px; line-height: 1.4; margin-bottom: 2px; }
.name, .handle { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name { font-weight: 600; }
.handle { flex-shrink: 20; }
.handle, .time, .context, .mention, footer { color: var(--muted); }
.handle, .time, .context, .mention { text-decoration: none; }
.handle:hover, .time:hover, .context:hover, .mention:hover { text-decoration: underline; }
.time { margin-left: auto; font-size: 13px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.continued > .time { margin: 0; line-height: 25px; text-align: center; }
.context { display: block; font-size: 14px; }
.content > .context + * { margin-top: 2px; }
.content > .context + .media { margin-top: 8px; }

.text { white-space: pre-wrap; overflow-wrap: anywhere; }
.opening > .content > .text { font-size: 21px; line-height: 1.45; letter-spacing: -0.01em; }

.media.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-items: start; }
figure { margin: 0; }
figure img { display: block; max-width: 100%; height: auto; border-radius: 10px; background: var(--fill); }
figcaption { margin-top: 6px; font-size: 14px; }

.card, blockquote { border: 1px solid var(--line); border-radius: 10px; padding: 12px 16px; font-size: 15px; line-height: 1.5; }
.card { display: grid; gap: 2px; text-decoration: none; overflow-wrap: anywhere; }
.card:hover { border-color: var(--muted); }
.card strong { font-weight: 600; }
.card span, .card small { color: var(--muted); font-size: 14px; }
blockquote { margin: 0; }
blockquote.unavailable { color: var(--muted); }
blockquote > header + * { margin-top: 0; }

footer { margin-top: 64px; padding-left: 56px; font-size: 14px; }

@media (max-width: 540px) {
  body { padding: 24px 16px 48px; }
  .post { grid-template-columns: 32px minmax(0, 1fr); column-gap: 12px; margin-top: 32px; }
  .avatar { width: 32px; height: 32px; }
  .opening > .content > .text { font-size: 19px; }
  .continued > .time { font-size: 11px; }
  footer { padding-left: 44px; }
}
@media print {
  .post { break-inside: avoid-page; }
}
`;
