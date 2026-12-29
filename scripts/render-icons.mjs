import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const images = [];
  for (const { svg, size } of JSON.parse(readFileSync(0, "utf8"))) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    );
    images.push((await page.screenshot({ omitBackground: true })).toString("base64"));
  }
  console.log(JSON.stringify(images));
} finally {
  await browser.close();
}
