import { parseHTML } from "linkedom";
import { EVIDENCE_DERIVATIVE_LIMITS as limits } from "./evidence-derivative.ts";
import { DEFUDDLE_SIDECAR_PATH, type DefuddleEvidenceExtraction } from "./onefile-evidence.ts";

const maxDepth = 128;
const maxNodes = 65_536;
const omitted = new Set(["head", "script", "style", "template", "noscript", "iframe", "object", "embed", "svg", "math"]);
const blocks = new Set([
  "address", "article", "aside", "blockquote", "dd", "div", "dl", "dt", "figcaption", "figure", "footer",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
]);
const lines = new Set(["br", "li", "tr"]);
const cells = new Set(["td", "th"]);
const htmlSpace = /[\t\n\f\r ]+/gu;

type ImageReference = Pick<DefuddleEvidenceExtraction["media"][number], "alt" | "path">;

export function projectDefuddleFragment(html: string): { text: string | null; images: ImageReference[] } {
  const { document, Element: FragmentElement } = parseHTML(html);
  const chunks: string[] = [];
  const images: ImageReference[] = [];
  let visited = 0;

  function renderChildren(parent: Node, depth: number): void {
    if (depth >= maxDepth) throw new RangeError("Defuddle fragment nesting exceeds the evidence limit");
    for (let node = parent.firstChild; node !== null; node = node.nextSibling) {
      if (++visited > maxNodes) throw new RangeError("Defuddle fragment node count exceeds the evidence limit");
      if (node.nodeType === 3) {
        chunks.push((node.nodeValue ?? "").replace(htmlSpace, " "));
        continue;
      }
      if (!(node instanceof FragmentElement)) continue;
      const name = node.localName;
      if (omitted.has(name)) continue;
      if (name === "img") {
        const alt = (node.getAttribute("alt") ?? "").replace(htmlSpace, " ").replace(/^ | $/gu, "");
        const path = node.getAttribute("src");
        if (path !== null && path.length <= limits.fieldBytes && DEFUDDLE_SIDECAR_PATH.test(path)) {
          if (images.length >= limits.selectedMedia) throw new RangeError("Defuddle image reference limit exceeded");
          images.push({ path, alt });
        }
        if (alt) chunks.push("[" + alt + "]");
        continue;
      }
      const startsLine = lines.has(name);
      const boundary = blocks.has(name) ? "\n\n" : startsLine ? "\n" : cells.has(name) ? " " : "";
      chunks.push(boundary);
      renderChildren(node, depth + 1);
      if (!startsLine) chunks.push(boundary);
    }
  }

  renderChildren(document, 0);
  const text = chunks.join("").replace(/ +/gu, " ").replace(/ *\n */gu, "\n").replace(/\n{3,}/gu, "\n\n").trim();
  if (Buffer.byteLength(text) > limits.textBytes) throw new RangeError("Extracted text exceeds the evidence byte limit");
  return { text: text || null, images };
}
