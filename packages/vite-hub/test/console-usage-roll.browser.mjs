import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { rpcCall, rpcOutput, rpcRoute } from "./support/browser-rpc.mjs";

const origin = process.env.CONSOLE_TEST_URL ?? "http://127.0.0.1:3087";

function sample() {
  const value = [...document.querySelectorAll(".usage-headline__item")]
    .find(item => item.querySelector(".usage-headline__label")?.textContent === "Sessions")
    ?.querySelector(".usage-headline__value");
  const frames = [];
  let running = true;
  const tick = () => {
    const current = [...document.querySelectorAll(".usage-headline__item")]
      .find(item => item.querySelector(".usage-headline__label")?.textContent === "Sessions")
      ?.querySelector(".usage-headline__value");
    const moving = [...(value?.querySelectorAll("[data-motion-glyph]") ?? [])]
      .filter(glyph => glyph.style.translate)
      .map(glyph => ({ digit: glyph.dataset.motionGlyph, y: Number.parseFloat(glyph.style.translate.split(" ")[1] ?? "0") }));
    frames.push({ same: current === value, moving });
    if (running) requestAnimationFrame(tick);
  };
  tick();
  window.stopSample = () => {
    running = false;
    return { frames, text: value?.textContent, connected: value?.isConnected };
  };
}

async function changePeriod(page, label, total) {
  await page.evaluate(sample);
  await page.getByRole("button", { name: label, exact: true }).click();
  await page.waitForFunction((text) => {
    const value = document.querySelector(".usage-headline__item[aria-pressed=true] .usage-headline__value");
    return value?.textContent === text && !value.querySelector("[data-motion-glyphs]");
  }, total, { timeout: 10_000 });
  return page.evaluate(() => window.stopSample());
}

test("the usage headline rolls its digits when the period changes", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${origin}/_vitehub/usage?metric=sessions`);
    await page.locator(".usage-headline__value").first().waitFor();
    await page.mouse.move(1279, 799);
    assert.equal(await page.locator(".usage-headline__item[aria-pressed=true] .usage-headline__value").textContent(), "19");

    const down = await changePeriod(page, "7 days", "10");
    assert.ok(down.connected, "the headline value stays on the page");
    assert.ok(down.frames.every(frame => frame.same), "the headline value is the same element in every frame");
    const fewer = down.frames.flatMap(frame => frame.moving);
    assert.ok(fewer.length > 0, "digits roll from 19 to 10");
    assert.ok(fewer.some(glyph => ["1", "0"].includes(glyph.digit) && glyph.y < -0.1), `a new digit comes from above: ${JSON.stringify(fewer.slice(0, 4))}`);
    assert.ok(fewer.some(glyph => glyph.digit === "9" && glyph.y > 0.1), "the old 9 leaves downward");
    assert.ok(!fewer.some(glyph => glyph.digit === "1" && glyph.y > 0.1), "the tens digit 1 stays");

    const up = await changePeriod(page, "30 days", "19");
    assert.ok(up.frames.every(frame => frame.same), "the headline value is the same element in every frame");
    const more = up.frames.flatMap(frame => frame.moving);
    assert.ok(more.some(glyph => glyph.digit === "9" && glyph.y > 0.1), "the new 9 comes from below");
  }
  finally {
    await browser.close();
  }
});

test("on a phone the usage filters open above the results and stay put while usage loads", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let release;
    const released = new Promise((resolve) => { release = resolve; });
    await page.route(rpcRoute, async (route) => {
      const { operation } = rpcCall(route);
      if (operation !== "invocations.usage") return route.continue();
      const fixture = await (await route.fetch()).json();
      await released;
      const [model] = fixture.output.models;
      const models = Array.from({ length: 40 }, (_, index) => ({ ...model, model: `${model.model}-${index + 1}` }));
      return rpcOutput(route, operation, { ...fixture.output, costSupported: false, models });
    });
    await page.goto(`${origin}/_vitehub/usage`);
    const loading = await page.getByRole("status", { name: "Loading usage" }).boundingBox();

    const search = page.getByRole("searchbox", { name: "Search sessions" });
    assert.equal(await search.count(), 0, "the filters start closed, so the chart stays in view");
    const toggle = page.getByRole("button", { name: /^Filters/ });
    await toggle.focus();
    await page.keyboard.press("Enter");
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await page.keyboard.press("Tab");
    assert.ok(await search.evaluate(element => element === document.activeElement), "Tab goes from Filters to the search field");
    const before = await search.boundingBox();
    assert.ok(before && before.y >= 0 && before.y + before.height <= 844, `the search field is in view while usage loads: ${JSON.stringify(before)}`);

    release();
    await page.locator("[data-slot=usage-model-breakdown] li").nth(40).waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.evaluate(() => document.querySelector(".usage-page").scrollHeight > innerHeight), "the results are taller than one screen");
    const metrics = page.getByRole("group", { name: "Usage metric" });
    assert.equal(await metrics.getByRole("button").count(), 2);
    assert.equal((await metrics.boundingBox()).height, loading.height, "the headline keeps its height when spend is unavailable");
    const after = await search.boundingBox();
    assert.ok(Math.abs(after.y - before.y) < 0.5, `the search field moved from ${before.y} to ${after.y}`);
    assert.ok(await search.evaluate(element => element === document.activeElement), "the search field keeps focus");

    await page.setViewportSize({ width: 1280, height: 800 });
    await search.waitFor();
    assert.equal(await toggle.count(), 0, "the desktop has no Filters button");
    assert.equal(await page.locator("main #usage-filters").count(), 0, "the desktop filters stay in the side column");
  }
  finally {
    await browser.close();
  }
});
