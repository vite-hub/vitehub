import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const origin = process.env.CONSOLE_TEST_URL ?? "http://127.0.0.1:3087";

test("Console pages start 8px below the header or toolbar and keep their side gutters", async () => {
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width < 640 });
      for (const [path, selector] of [
        ["auth", '[aria-label="Auth totals"]'],
        ["comments", "table"],
        ["usage", ".usage-page__controls"],
        ["webhooks", "section:first-child"],
      ]) {
        await page.goto(`${origin}/_vitehub/${path}`);
        if (path === "usage") await page.locator("[data-slot=usage-model-breakdown]").waitFor();
        const area = page.locator(".vitehub-console-page");
        const content = area.locator(selector).first();
        await content.waitFor();
        const bounds = await area.boundingBox();
        const first = await content.boundingBox();
        const context = `${path} at ${width}px`;
        assert.equal(first.y - bounds.y, 8, context);
        assert.equal(first.x - bounds.x, width < 640 ? 16 : 24, context);
        assert.ok(await area.evaluate(el => el.scrollWidth <= el.clientWidth), `${context} scrolls horizontally`);
      }
      await page.close();
    }
  }
  finally {
    await browser.close();
  }
});
