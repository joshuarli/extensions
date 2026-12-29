import { imageSources, noteMarkdown, parseNote } from "../../apple-notes-cli/reference/html.ts";

const samples = [
  "<h2># plain</h2><ol><li>---</li><li>===</li></ol>",
  "<div><h1>Title</h1></div>\n<div>One</div>\n<div>Two<br></div>\n<div><br></div>\n<div>Three</div>\n",
  "<div>Other first line</div>",
  "<div>a <b>bold </b><b>run</b><i> x </i><strike>old</strike> 2*3 <u>under</u></div>",
  "<div><h2>Part</h2></div><ul><li>a</li><ul><li>b<br></li></ul><li>c<ol><li>one</li><li>two</li></ol></li></ul><div>after</div>",
  "<ul><li><div>a<ul><li>b</li><li>c</li></ul></div></li><li><span>d<ul><li>e</li></ul></span></li></ul>",
  "<table><tr><td>x<ul><li>one</li><li>two</li></ul></td></tr></table>",
  "<div><object><table><tbody><tr><td><div>A|B</div></td><td><div>C</div></td></tr><tr><td><div>1</div><div>2</div></td></tr></tbody></table></object></div>",
  "<div>Run <tt>ls</tt></div><div><tt>a  *b*</tt></div><div><tt><br></tt></div><div><tt>c</tt></div>",
  '<div><a href="https://example.com/a">site</a> <a href="applenotes:x">note</a> <a href="javascript:x">bad</a> https://example.com/a_b_c</div>',
  "<div># not</div><div>---</div><div>- kept as a list</div>",
  '<div>Before</div><div><img src="data:image/png;base64,AA=="><br></div><div><img src="data:image/png;base64,AA=="></div>',
  "<div>東京 &amp; café <b>你好</b> _ [] \\</div><div><code>``</code></div>",
  '<div><a href="https://example.org">https://example.org</a></div><img src="x"><img src="y"><img src="x">',
  "<div><h1>Other</h1></div><blockquote><div>quoted</div></blockquote>",
];
console.log(JSON.stringify(samples.map((source) => {
  const tree = parseNote(source);
  return { source, images: imageSources(tree), markdown: noteMarkdown(tree, "Title", (src) => "![](" + src + ")") };
})));
