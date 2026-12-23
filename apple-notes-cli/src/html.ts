import { parseHTML } from "linkedom";
import { escapeInline, isWebAddress, markdownLink } from "../../extension-tansu/src/markdown.ts";

const LIST_TAGS = new Set(["UL", "OL"]),
  HEADING_PREFIXES = new Map([["H1", "##"], ["H2", "###"], ["H3", "####"], ["H4", "#####"], ["H5", "######"], ["H6", "######"]]),
  BLOCK_TAGS = new Set(["DIV", "P", "BLOCKQUOTE", "TABLE", "LI", ...LIST_TAGS, ...HEADING_PREFIXES.keys()]),
  BLOCK_SELECTOR = [...BLOCK_TAGS].join(","),
  PLAIN: Style = { bold: false, italic: false, strike: false, code: false, href: null };

/** Gives the Markdown for the picture at this address. */
export type EmbedImage = (source: string) => string;

interface Style {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly strike: boolean;
  readonly code: boolean;
  readonly href: string | null;
}

type Inline =
  | { readonly kind: "text"; readonly text: string; readonly style: Style }
  | { readonly kind: "image"; readonly markdown: string }
  | { readonly kind: "break" };

type Block =
  | { readonly kind: "blank" }
  | { readonly kind: "line"; readonly text: string; readonly markdown: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "other"; readonly text: string; readonly markdown: string };

export function parseNote(html: string): Element {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`) as unknown as { document: Document };
  return document.body;
}

export function imageSources(note: Element): string[] {
  return [...new Set([...note.querySelectorAll("img")].flatMap((image) => image.getAttribute("src") ?? []))];
}

/** Leaves out the first line when it repeats the title. */
export function noteMarkdown(note: Element, title: string, embedImage: EmbedImage): string {
  const blocks = readBlocks(note, PLAIN, embedImage),
    first = blocks.findIndex(({ kind }) => kind !== "blank"),
    opening = blocks[first];
  if (opening && opening.kind !== "blank" && opening.text === squash(title)) blocks.splice(first, 1);
  return joinBlocks(blocks);
}

function joinBlocks(blocks: readonly Block[]): string {
  let markdown = "",
    previous: Block["kind"] = "blank";
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    if (block.kind !== "blank") {
      let text = block.kind === "code" ? block.text : block.markdown;
      if (block.kind === "code") {
        for (;;) {
          const offset = blocks.slice(index + 1).findIndex(({ kind }) => kind !== "blank"),
            next = blocks[index + 1 + offset];
          if (offset < 0 || next?.kind !== "code") break;
          text += "\n".repeat(offset + 1) + next.text;
          index += offset + 1;
        }
        const fence = backticks(text, 3);
        text = fence + "\n" + text + "\n" + fence;
      }
      const separator = markdown === "" ? "" : block.kind === "line" && previous === "line" ? "\n" : "\n\n";
      markdown += separator + text;
    }
    previous = block.kind;
  }
  return markdown;
}

function readBlocks(parent: Element, style: Style, embedImage: EmbedImage): Block[] {
  const blocks: Block[] = [];
  let inline: Inline[] = [];
  const flush = (): void => {
    if (inline.some((part) => part.kind !== "text" || part.text.trim() !== "")) {
      blocks.push(...lines(inline).map(lineBlock));
    }
    inline = [];
  };
  for (const node of parent.childNodes) {
    if (!isElement(node) || !(BLOCK_TAGS.has(node.tagName) || node.querySelector(BLOCK_SELECTOR))) {
      readInline(node, style, embedImage, inline);
      continue;
    }
    flush();
    const heading = HEADING_PREFIXES.get(node.tagName);
    if (heading) {
      const text = squash(node.textContent),
        parts = lines(readChildren(node, PLAIN, embedImage)).map(renderInline).filter(Boolean);
      blocks.push(parts.length === 0 ? { kind: "blank" } : { kind: "other", text, markdown: heading + " " + parts.join(" ") });
    } else if (LIST_TAGS.has(node.tagName)) {
      const markdown = readList(node, embedImage);
      if (markdown) blocks.push({ kind: "other", text: "", markdown });
    } else if (node.tagName === "TABLE") {
      const markdown = readTable(node, embedImage);
      if (markdown) blocks.push({ kind: "other", text: "", markdown });
    } else {
      const inner = readBlocks(node, styleOf(node, style), embedImage);
      blocks.push(...(inner.length === 0 ? [{ kind: "blank" } as const] : inner));
    }
  }
  flush();
  return blocks;
}

function lineBlock(parts: readonly Inline[]): Block {
  const text = squash(parts.map((part) => part.kind === "text" ? part.text : "").join("")),
    markdown = renderInline(parts);
  if (markdown === "") return { kind: "blank" };
  if (parts.every((part) => part.kind === "text" && (part.style.code || part.text.trim() === ""))) {
    return { kind: "code", text: parts.map((part) => part.kind === "text" ? part.text : "").join("").replaceAll("\u{A0}", " ").trimEnd() };
  }
  return { kind: "line", text, markdown: markdown.replace(/^(#{1,6}(?=\s|$)|-{2,}|=+$|~{3,})/u, String.raw`\$&`) };
}

function readList(list: Element, embedImage: EmbedImage): string {
  const items: string[] = [];
  let number = 0;
  for (const child of list.children) {
    if (LIST_TAGS.has(child.tagName)) {
      const nested = readList(child, embedImage);
      if (nested) items.push(indent(nested, list.tagName === "OL" ? 3 : 2));
      continue;
    }
    const nested = innerLists(child).map((inner) => readList(inner, embedImage)),
      text = lines(readChildren(withoutLists(child), PLAIN, embedImage)).map(renderInline).filter(Boolean),
      content = [...text, ...nested.filter(Boolean)].join("\n");
    if (content === "") continue;
    number++;
    const marker = list.tagName === "OL" ? `${number}. ` : "- ";
    items.push(marker + indent(content, marker.length).trimStart());
  }
  return items.join("\n");
}

function innerLists(item: Element): Element[] {
  return [...item.querySelectorAll("ul, ol")].filter((inner) => inner.parentElement?.closest("li, ul, ol") === item);
}

function withoutLists(item: Element): Element {
  const copy = item.cloneNode(true) as Element;
  for (const inner of copy.querySelectorAll("ul, ol")) inner.remove();
  return copy;
}

function readTable(table: Element, embedImage: EmbedImage): string {
  const rows = [...table.querySelectorAll("tr")].map((row) =>
      [...row.children].map((cell) =>
        lines(readChildren(cell, PLAIN, embedImage)).map(renderInline).filter(Boolean).join(" ").replaceAll("|", String.raw`\|`))),
    width = Math.max(0, ...rows.map((row) => row.length)),
    [header, ...rest] = rows.map((row) => `| ${Array.from({ length: width }, (_, column) => row[column] ?? "").join(" | ")} |`);
  return header === undefined || width === 0 ? "" : [header, "|" + " --- |".repeat(width), ...rest].join("\n");
}

/** Reads everything below a node as lines of text. */
function readChildren(parent: Element, style: Style, embedImage: EmbedImage): Inline[] {
  const parts: Inline[] = [];
  for (const node of parent.childNodes) {
    if (!isElement(node) || !(BLOCK_TAGS.has(node.tagName) || node.querySelector(BLOCK_SELECTOR))) readInline(node, style, embedImage, parts);
    else {
      if (parts.length > 0 && parts.at(-1)?.kind !== "break") parts.push({ kind: "break" });
      parts.push(...readChildren(node, styleOf(node, style), embedImage), { kind: "break" });
    }
  }
  return parts;
}

function readInline(node: Node, style: Style, embedImage: EmbedImage, parts: Inline[]): void {
  if (!isElement(node)) {
    if (node.nodeType === 3 && node.textContent) parts.push({ kind: "text", text: node.textContent, style });
    return;
  }
  if (node.tagName === "BR") parts.push({ kind: "break" });
  else if (node.tagName === "IMG") parts.push({ kind: "image", markdown: embedImage(node.getAttribute("src") ?? "") });
  else for (const child of node.childNodes) readInline(child, styleOf(node, style), embedImage, parts);
}

function styleOf(element: Element, style: Style): Style {
  switch (element.tagName) {
    case "B":
    case "STRONG":
      return { ...style, bold: true };
    case "I":
    case "EM":
      return { ...style, italic: true };
    case "STRIKE":
    case "S":
    case "DEL":
      return { ...style, strike: true };
    case "TT":
    case "CODE":
    case "PRE":
      return { ...style, code: true };
    case "A":
      return { ...style, href: element.getAttribute("href") };
    default:
      return style;
  }
}

function lines(parts: readonly Inline[]): Inline[][] {
  const result: Inline[][] = [[]];
  for (const part of parts) {
    if (part.kind === "break") result.push([]);
    else result.at(-1)!.push(part);
  }
  if (result.length > 1 && result.at(-1)!.length === 0) result.pop();
  return result;
}

function renderInline(parts: readonly Inline[]): string {
  const merged: Inline[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (part.kind === "text" && last?.kind === "text" && sameStyle(part.style, last.style)) {
      merged[merged.length - 1] = { ...last, text: last.text + part.text };
    } else merged.push(part);
  }
  return merged.map((part) => part.kind === "text" ? renderText(part.text, part.style) : part.kind === "image" ? part.markdown : "")
    .join("").replaceAll(/ {2,}/gu, " ").trim();
}

function renderText(source: string, style: Style): string {
  const text = source.replaceAll(/\s+/gu, " "),
    content = text.trim();
  if (content === "") return text;
  let markdown: string;
  if (style.href !== null && isWebAddress(style.href)) {
    markdown = content === style.href ? `<${new URL(style.href).href}>` : markdownLink(content, style.href);
  } else if (style.code) {
    const fence = backticks(content, 1),
      gap = content.startsWith("`") || content.endsWith("`") ? " " : "";
    markdown = fence + gap + content + gap + fence;
  } else markdown = escapeKeepingAddresses(content);
  if (style.strike) markdown = `~~${markdown}~~`;
  if (style.italic) markdown = `*${markdown}*`;
  if (style.bold) markdown = `**${markdown}**`;
  return (text.startsWith(" ") ? " " : "") + markdown + (text.endsWith(" ") ? " " : "");
}

function escapeKeepingAddresses(text: string): string {
  return text.split(/(https?:\/\/[^\s<>]+)/u).map((part, index) => index % 2 === 1 ? part : escapeInline(part)).join("");
}

function sameStyle(a: Style, b: Style): boolean {
  return a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.code === b.code && a.href === b.href;
}

function backticks(text: string, atLeast: number): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/gu)].map(([run]) => run.length));
  return "`".repeat(Math.max(atLeast, longest + 1));
}

function indent(text: string, width: number): string {
  return text.split("\n").map((line) => " ".repeat(width) + line).join("\n");
}

function squash(text: string): string {
  return text.replaceAll(/\s+/gu, " ").trim();
}

function isElement(node: Node): node is Element {
  return node.nodeType === 1;
}
