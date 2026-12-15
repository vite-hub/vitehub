import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4870";

test("the homepage draws only the primitive icons in view", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1350, height: 940 }, reducedMotion: "reduce" });
  await page.goto(base);

  const tiles = page.locator("a.primitive-tile");
  const first = tiles.first();
  const last = tiles.last();
  await first.locator("canvas").waitFor();
  assert.equal(await last.locator("canvas").count(), 0);

  await last.scrollIntoViewIfNeeded();
  await page.waitForFunction((tile) => {
    const canvas = tile.querySelector("canvas");
    if (!canvas) return false;
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    return pixels.data.some(value => value > 0);
  }, await last.elementHandle());
  await first.locator("canvas").waitFor({ state: "detached" });

  await page.setViewportSize({ width: 412, height: 823 });
  await last.scrollIntoViewIfNeeded();
  await page.locator(".primitive-lines canvas").first().waitFor({ state: "detached" });
  assert.ok(await last.isVisible());
});

test("the CMS demo keeps drafts and page comments with their post", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.goto(new URL("/cms", base).href);
  const demo = page.locator("#editor:not([inert])");
  const title = demo.getByRole("textbox", { name: "Title" });
  const button = (name) => demo.getByRole("button", { name, exact: true });

  await title.fill("A new heading");
  await button("Watch Mia type").click();
  assert.match(await demo.getByLabel("Last paragraph").inputValue(), /harbour/);
  await demo.getByRole("tab", { name: "Live site" }).click();
  await button("The crossing").click();
  await demo.getByRole("textbox", { name: "Page comment" }).fill("Could we change this heading?");
  await button("Comment as Mia").click();
  await demo.getByRole("tab", { name: "CMS" }).click();
  assert.equal(await demo.locator("blockquote").first().textContent(), "The crossing");
  await button("Resolve").first().click();
  await button("islands.md").click();
  assert.ok(await button("Comments (0)").isVisible());
  await button("crossing.md").click();
  assert.equal(await title.inputValue(), "A new heading");
  assert.ok(await button("Comments (1)").isVisible());
  await button("Publish").click();
  assert.equal(await demo.locator("article h3").innerText(), "A new heading");
});
