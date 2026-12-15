import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4870";

test("search keeps the query clear of both controls and aligned with results", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, reducedMotion: "reduce" });
  await page.route("**/api/_docs/search.json", route => route.fulfill({ status: 404 }), { times: 1 });
  await page.goto(`${base}/docs/agents/agent-definitions`);
  await page.waitForFunction(() => document.getElementById("__nuxt")?.__vue_app__?.config.globalProperties.$nuxt?.isHydrating === false);
  await page.evaluate(() => document.fonts.ready);
  await page.keyboard.press("ControlOrMeta+k");

  const dialog = page.getByRole("dialog");
  const input = dialog.getByLabel("Search docs", { exact: true });
  await input.fill("Agent Drivers");
  const retry = dialog.getByRole("button", { name: "Try again" });
  await retry.waitFor();
  assert.ok((await retry.boundingBox()).y < 320, "keep retry above the software keyboard");
  await retry.press("Enter");
  const title = dialog.getByText("Agent Drivers", { exact: true }).first();
  await title.waitFor();
  assert.equal(await input.inputValue(), "Agent Drivers");
  assert.ok(await input.evaluate(el => el === document.activeElement));
  for (const width of [1360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const field = await input.boundingBox();
    const icon = await dialog.locator('[data-slot="leadingIcon"]').first().boundingBox();
    const close = await dialog.getByRole("button", { name: "Close search" }).boundingBox();
    const result = await title.boundingBox();
    assert.ok(field.x - (icon.x + icon.width) >= 8, "leave space after the magnifier");
    assert.ok(field.x + field.width <= close.x, "keep long queries out of the close button");
    assert.ok(Math.abs(result.x - field.x) <= 1, "line up the query and title");
  }

  await input.press("Enter");
  await page.waitForURL("**/docs/agents/agent-drivers");
});
