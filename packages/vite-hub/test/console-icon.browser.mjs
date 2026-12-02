// Run against the Console playground: CONSOLE_TEST_URL=http://127.0.0.1:3087 node --test test/console-icon.browser.mjs
// The playground page `icons.html` draws every icon name of the Console sources with the Console `Icon`, in running
// text and in flex rows. Each name must draw an SVG with shapes and a box.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const origin = process.env.CONSOLE_TEST_URL ?? "http://127.0.0.1:3087";

/** Each row of the page: its icon name, its context, and the shape count and size of its SVG. */
function readRows() {
  return [...document.querySelectorAll("[data-name]")].map((row) => {
    const svg = row.querySelector("[data-icon] svg");
    const box = svg?.getBoundingClientRect();
    return {
      name: row.dataset.name,
      context: row.dataset.context,
      paths: svg?.childElementCount ?? 0,
      size: box && [box.width, box.height].map(value => Math.round(value * 100) / 100),
    };
  });
}

test("the Console Icon draws every Console icon name", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${origin}/_vitehub/icons.html`);
    await page.locator("main[data-names]").waitFor();
    const count = Number(await page.locator("main").getAttribute("data-names"));
    assert.ok(count > 100, `the page found only ${count} icon names`);
    // Lucide icons outside the client bundle load after the first render. Wait until every SVG has its shapes.
    await page.waitForFunction(() => [...document.querySelectorAll("[data-icon] svg")].every(svg => svg.childElementCount > 0) && document.querySelectorAll("[data-icon] svg").length === document.querySelectorAll("[data-icon]").length, undefined, { timeout: 30_000 });
    const rows = await page.evaluate(readRows);
    assert.equal(new Set(rows.map(row => row.name)).size, count);
    for (const row of rows) {
      const where = `${row.name} (context ${row.context})`;
      assert.ok(row.paths > 0, `${where}: the icon drew no shapes`);
      assert.ok(row.size && row.size[0] > 0 && row.size[1] > 0, `${where}: the icon has no box`);
    }
    console.log(`${count} icon names, ${rows.length} rows: every icon drew its shapes`);
  }
  finally {
    await browser.close();
  }
});
