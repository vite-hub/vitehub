import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4870";

test("short article and tutorial titles share a row with Copy page on phones", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  for (const path of ["/docs/getting-started", "/docs/getting-started/first-agent"]) {
    await page.goto(base + path);
    await page.evaluate(() => document.fonts.ready);
    const title = await page.getByRole("heading", { level: 1 }).boundingBox();
    const copy = await page.getByRole("button", { name: "Copy page as Markdown" }).boundingBox();
    assert.ok(copy.x >= title.x + title.width && copy.y < title.y + title.height && title.y < copy.y + copy.height, path);
  }
});

test("page actions and MCP setup fit a narrow touch screen", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const viewport = { width: 320, height: 844 };
  const page = await browser.newPage({ viewport, hasTouch: true, reducedMotion: "reduce" });
  await page.goto(`${base}/docs/agents/agent-definitions`);
  await page.waitForFunction(() => document.getElementById("__nuxt")?.__vue_app__);
  await page.getByRole("button", { name: "More page actions" }).tap();
  await page.getByRole("menuitem", { name: "Set up MCP" }).tap();
  await page.getByRole("menuitem", { name: "Copy MCP server URL" }).waitFor();
  await page.evaluate(() => document.fonts.ready);

  for (const menu of await page.getByRole("menu").all()) {
    const box = await menu.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= viewport.width);
    for (const item of await menu.getByRole("menuitem").all()) {
      const label = item.locator('[data-slot="itemLabel"]');
      const clipped = await label.evaluate(el => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight);
      assert.equal(clipped, false, await item.innerText());
      assert.ok((await item.boundingBox()).height >= 44, "leave enough room to tap each action");
    }
  }
});

test("standalone pages distinguish section headings from body text", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${base}/about`);
  const heading = page.getByRole("heading", { level: 2 }).first();
  const paragraph = page.locator("main p").first();
  const weight = el => Number(getComputedStyle(el).fontWeight);
  assert.ok(await heading.evaluate(weight) > await paragraph.evaluate(weight));
});
