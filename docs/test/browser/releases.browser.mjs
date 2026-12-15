import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4870";

test("clearing release filters returns focus to the selector even with no matches", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  for (const primitive of ["core", "compress"]) {
    await page.goto(`${base}/releases?for=${primitive}&breaking=1`);
    await page.waitForFunction(() => document.getElementById("__nuxt")?.__vue_app__?.config.globalProperties.$nuxt?.isHydrating === false);
    assert.equal(await page.getByText("No matching releases").isVisible(), primitive === "compress");
    await page.getByRole("button", { name: "Clear filters" }).press("Enter");
    await page.waitForURL(`${base}/releases`);
    assert.ok(await page.getByRole("button", { name: "Filter releases by primitive" }).evaluate(el => el === document.activeElement));
  }
});
