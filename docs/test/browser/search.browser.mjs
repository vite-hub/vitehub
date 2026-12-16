import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4870";

async function openSearch(page, touch = false) {
  await page.addInitScript(() => Object.defineProperty(navigator.connection, "saveData", { value: true }));
  await page.goto(`${base}/docs/agents/agent-definitions`);
  await page.waitForFunction(() => document.getElementById("__nuxt")?.__vue_app__?.config.globalProperties.$nuxt?.isHydrating === false);
  await page.evaluate(() => document.fonts.ready);
  if (touch) {
    const header = page.locator(".vh-docs-header > header");
    const brand = await header.locator(".vh-brand-mark").boundingBox();
    assert.ok(brand && brand.width > 0 && brand.x >= 0);
    assert.equal(await header.getByRole("button", { name: "Search docs" }).count(), 0);
    await header.getByRole("button", { name: "Open menu" }).tap();
    const menu = page.getByRole("dialog", { name: "Navigation" });
    await menu.getByRole("button", { name: "Search docs" }).tap();
    await menu.waitFor({ state: "hidden" });
  }
  else await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: "Search docs" });
  return { dialog, input: dialog.getByLabel("Search docs", { exact: true }) };
}

test("search keeps the query clear of both controls and aligned with results", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, reducedMotion: "reduce" });
  const index = Promise.withResolvers();
  await page.route("**/api/_docs/search.json", async route => {
    await index.promise;
    await route.fulfill({ status: 404 });
  }, { times: 1 });
  const { dialog, input } = await openSearch(page);
  await dialog.getByText("Browse docs", { exact: true }).waitFor();
  await input.fill("qzxvzzzxvzz");
  await dialog.getByText("Loading search…").waitFor();
  await input.fill("Agent Drivers");
  await dialog.getByRole("option").filter({ hasText: "Agent Drivers" }).first().waitFor();
  index.resolve();
  await dialog.getByRole("alert").getByText("Showing page matches only").waitFor();
  const retry = dialog.getByRole("button", { name: "Retry search" });
  await retry.waitFor();
  assert.ok((await dialog.getByRole("alert").boundingBox()).height < 130, "keep recovery above page matches");
  assert.equal(await retry.locator("svg, .iconify").count(), 0);
  assert.ok((await retry.boundingBox()).y < 320, "keep retry above the software keyboard");
  await retry.press("Enter");
  await dialog.getByRole("alert").waitFor({ state: "hidden" });
  await dialog.getByRole("status").waitFor({ state: "hidden" });
  const title = dialog.getByText("Agent Drivers", { exact: true }).first();
  await title.waitFor();
  assert.equal(await input.inputValue(), "Agent Drivers");
  assert.ok(await input.evaluate(el => el === document.activeElement));
  for (const width of [1360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const field = await input.boundingBox();
    const icon = await dialog.locator('.vh-search-field > :first-child').first().boundingBox();
    const close = await dialog.getByRole("button", { name: "Close search" }).boundingBox();
    const result = await title.boundingBox();
    assert.ok(field.x - (icon.x + icon.width) >= 8, "leave space after the magnifier");
    assert.ok(field.x + field.width <= close.x, "keep long queries out of the close button");
    assert.ok(Math.abs(result.x - field.x) <= 1, "line up the query and title");
  }

  await input.fill("qzxvzzzxvzz");
  await dialog.getByRole("status").getByText("No matching pages").waitFor();
  await input.fill("Agent Drivers");
  await title.waitFor();
  await input.press("Enter");
  await page.waitForURL("**/docs/agents/agent-drivers");
});

test("touch users can browse sections during an outage and resume search on reconnect", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: "dark", hasTouch: true, isMobile: true });
  await page.route("**/api/_docs/search.json", route => route.fulfill({ status: 404 }), { times: 1 });
  const { dialog, input } = await openSearch(page, true);
  await input.fill("Agent Drivers");
  await dialog.getByRole("button", { name: "Browse sections" }).tap();
  assert.equal(await input.inputValue(), "");
  assert.ok(await input.evaluate(el => el === document.activeElement));
  await dialog.getByText("Browse docs", { exact: true }).waitFor();
  await page.context().setOffline(true);
  await input.fill("Agent Drivers");
  await dialog.getByRole("alert").getByText("You’re offline").waitFor();
  await page.context().setOffline(false);
  await dialog.getByRole("alert").waitFor({ state: "hidden" });
  await dialog.getByText("Agent Drivers", { exact: true }).first().waitFor();
  assert.equal(await input.inputValue(), "Agent Drivers");
  assert.ok(await input.evaluate(el => el === document.activeElement));
});
