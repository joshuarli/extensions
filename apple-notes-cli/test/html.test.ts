import { describe, expect, it } from "vitest";
import { imageSources, noteMarkdown, parseNote } from "../reference/html.ts";

function convert(html: string, title = "Title"): string {
  return noteMarkdown(parseNote(html), title, (source) => `![](${source})`);
}

describe("Apple Notes text", () => {
  it("drops a first line that repeats the title and keeps the lines and gaps", () => {
    expect(convert("<div><h1>Title</h1></div>\n<div>One</div>\n<div>Two<br></div>\n<div><br></div>\n<div>Three</div>\n"))
      .toBe("One\nTwo\n\nThree");
    expect(convert("<div>Other first line</div>")).toBe("Other first line");
  });

  it("keeps emphasis outside the spaces and joins runs of one style", () => {
    expect(convert("<div>a <b>bold </b><b>run</b><i> x </i><strike>old</strike> 2*3 <u>under</u></div>"))
      .toBe("a **bold run** *x* ~~old~~ 2\\*3 under");
  });

  it("writes headings, lists inside lists and numbers", () => {
    expect(convert(
      "<div><h2>Part</h2></div><ul><li>a</li><ul><li>b<br></li></ul><li>c<ol><li>one</li><li>two</li></ol></li></ul><div>after</div>",
    )).toBe("### Part\n\n- a\n  - b\n- c\n  1. one\n  2. two\n\nafter");
  });

  it("keeps a list that sits deeper inside a list item, a cell or a line", () => {
    expect(convert("<ul><li><div>a<ul><li>b</li><li>c</li></ul></div></li><li><span>d<ul><li>e</li></ul></span></li></ul>"))
      .toBe("- a\n  - b\n  - c\n- d\n  - e");
    expect(convert("<table><tr><td>x<ul><li>one</li><li>two</li></ul></td></tr></table>")).toBe("| x one two |\n| --- |");
  });

  it("writes a table with its pipes escaped", () => {
    expect(convert(
      "<div><object><table><tbody><tr><td><div>A|B</div></td><td><div>C</div></td></tr><tr><td><div>1</div><div>2</div></td></tr></tbody></table></object></div>",
    )).toBe("| A\\|B | C |\n| --- | --- |\n| 1 2 |  |");
  });

  it("keeps monospaced lines as one block of code", () => {
    expect(convert("<div>Run <tt>ls</tt></div><div><tt>a  *b*</tt></div><div><tt><br></tt></div><div><tt>c</tt></div>"))
      .toBe("Run `ls`\n\n```\na  *b*\n\nc\n```");
  });

  it("links only to web addresses and leaves a typed address as it is", () => {
    expect(convert(
      '<div><a href="https://example.com/a">site</a> <a href="applenotes:x">note</a> <a href="javascript:x">bad</a> https://example.com/a_b_c</div>',
    )).toBe("[site](<https://example.com/a>) note bad https://example.com/a_b_c");
  });

  it("does not let plain text become a heading or a rule", () => {
    expect(convert("<div># not</div><div>---</div><div>- kept as a list</div>")).toBe("\\# not\n\\---\n- kept as a list");
  });

  it("puts each picture where it was", () => {
    const html = '<div>Before</div><div><img src="data:image/png;base64,AA=="><br></div><div><img src="data:image/png;base64,AA=="></div>';
    expect(imageSources(parseNote(html))).toEqual(["data:image/png;base64,AA=="]);
    expect(convert(html)).toBe("Before\n![](data:image/png;base64,AA==)\n![](data:image/png;base64,AA==)");
  });
});
