import assert from "node:assert/strict";
import { test } from "node:test";
import { projectDefuddleFragment } from "../src/defuddle-fragment.ts";
import { EVIDENCE_DERIVATIVE_LIMITS as limits } from "../src/evidence-derivative.ts";

test("projects prose and ordered local image references without active content or URL resolution", () => {
  const fragment = `<article>
    <h2>Field &amp; archive notes</h2>
    <p>Read <a href="https://example.test/remote">the <em>original</em></a>.<br>Next line.</p>
    <picture><source srcset="https://example.test/remote"><img src="images/image-2.png" alt=" First &amp; second "></picture>
    <img src="images/image-2.png" alt="Duplicate">
    <img src="../images/image-2.png"><img src="https://example.test/images/image-2.png">
    <img src="images/image-2.png?remote=true"><img src="/images/image-2.png">
    <img src="images/image-2.png&#10;"><img src="images/image-2%2Epng">
    <script>ACTIVE</script><style>ACTIVE</style><template><img src="images/image-1.png" alt="ACTIVE"></template>
    <iframe src="https://example.test/remote">ACTIVE</iframe><svg><text>ACTIVE</text></svg>
    <p hidden><img src="images/image-3.png" alt="Historical figure"></p>
    <table><tr><th>First</th><td>Second</td></tr></table>
  </article>`;
  assert.deepEqual(projectDefuddleFragment(fragment), {
    text: "Field & archive notes\n\nRead the original.\nNext line.\n\n[First & second] [Duplicate]\n\n[Historical figure]\n\nFirst Second",
    images: [
      { path: "images/image-2.png", alt: "First & second" },
      { path: "images/image-2.png", alt: "Duplicate" },
      { path: "images/image-3.png", alt: "Historical figure" },
    ],
  });
  assert.deepEqual(projectDefuddleFragment("<p> <!-- empty --> </p>"), { text: null, images: [] });
});

test("rejects excessive fragment work and selected media", () => {
  assert.throws(() => projectDefuddleFragment("<div>".repeat(128) + "</div>".repeat(128)), /nesting exceeds/u);
  assert.throws(() => projectDefuddleFragment("<!-- -->".repeat(65_537)), /node count exceeds/u);
  assert.throws(() => projectDefuddleFragment("é".repeat(limits.textBytes / 2 + 1)), /text exceeds/u);
  assert.throws(
    () => projectDefuddleFragment('<img src="images/image-1.png">'.repeat(limits.selectedMedia + 1)),
    /image reference limit exceeded/u,
  );
});
