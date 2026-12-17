import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { rpcCall, rpcFailure, rpcOutput, rpcRoute } from "./support/browser-rpc.mjs";

const origin = process.env.CONSOLE_TEST_URL ?? "http://127.0.0.1:3087";

const cases = [
  { path: "env", title: "No Server Env declared", operation: "env.get", value: () => ({ entries: [] }) },
  {
    path: "blob",
    title: "No media yet",
    operation: "blob.list",
    value: () => ({ cursor: null, folders: [], items: [], limit: 100, prefix: "", store: "default", stores: ["default"] }),
  },
  { path: "email", title: "No Email yet", operation: "definitions.list", value: (fixture) => ({ ...fixture, records: [] }) },
  {
    path: "workspaces",
    title: "No Workspaces yet",
    operation: "definitions.list",
    value: (fixture) => ({ ...fixture, definitions: [] }),
    absent: ["No definition selected", "No Workspaces Definitions yet"],
  },
  {
    path: "kv",
    title: "This store is empty",
    operation: "kv.list",
    value: (fixture) => ({ ...fixture, keys: [] }),
    pane: "section[aria-label=Value]",
    absent: ["No keys yet"],
    once: "Keys show here when the application writes them.",
  },
  { path: "env", title: "Could not load Env declarations", operation: "env.get", fail: true },
];

function offsetFromPaneMiddle([title, selector]) {
  const heading = [...document.querySelectorAll("h2")].find((element) => element.textContent.trim() === title);
  const empty = heading?.closest("[data-slot=empty]");
  if (!empty) return undefined;
  let pane = selector ? empty.closest(selector) : empty.parentElement;
  while (pane && !selector && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
  pane ??= document.documentElement;
  const { top: paneTop, bottom: paneBottom } = pane.getBoundingClientRect();
  const area = { top: paneTop, bottom: paneBottom };
  const block = empty.getBoundingClientRect();
  for (let node = empty; node !== pane && node.parentElement; node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      const rect = sibling.getBoundingClientRect();
      if (sibling === node || !rect.height) continue;
      if (rect.bottom <= block.top) area.top = Math.max(area.top, rect.bottom);
      else if (rect.top >= block.bottom) area.bottom = Math.min(area.bottom, rect.top);
    }
  }
  const parts = [...empty.children].map((part) => part.getBoundingClientRect());
  const top = Math.min(...parts.map((part) => part.top));
  const bottom = Math.max(...parts.map((part) => part.bottom));
  return { offset: (top + bottom) / 2 - (area.top + area.bottom) / 2, height: area.bottom - area.top };
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 420, height: 800 }]) {
  test(`empty states sit in the middle of their pane at ${viewport.width}px`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport });
      for (const entry of cases) {
        await page.unrouteAll();
        await page.route(rpcRoute, async (route) => {
          const { operation } = rpcCall(route);
          if (operation !== entry.operation) return route.continue();
          if (entry.fail) return rpcFailure(route, operation, { status: 500, code: "CONSOLE_REQUEST_FAILED", message: "Synthetic failure." });
          const fixture = await (await route.fetch()).json();
          return rpcOutput(route, operation, entry.value(fixture.output));
        });
        await page.goto(`${origin}/_vitehub/${entry.path}`);
        await page.getByRole("heading", { name: entry.title }).waitFor();
        await page.mouse.move(viewport.width - 1, viewport.height - 1);
        for (const text of entry.absent ?? []) {
          assert.equal(await page.getByText(text, { exact: true }).count(), 0, `${entry.path}: shows "${text}"`);
        }
        if (entry.once) assert.equal(await page.getByText(entry.once, { exact: true }).count(), 1, `${entry.path}: "${entry.once}" is not shown once`);
        const position = await page.evaluate(offsetFromPaneMiddle, [entry.title, entry.pane]);
        assert.ok(position, `${entry.path}: no "${entry.title}" empty state`);
        assert.ok(
          Math.abs(position.offset) < position.height * 0.1,
          `${entry.path}: "${entry.title}" content is ${Math.round(position.offset)}px from the middle of the ${Math.round(position.height)}px free in its pane`,
        );
      }
    } finally {
      await browser.close();
    }
  });
}

test("a filter with no Env matches clears from the keyboard", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${origin}/_vitehub/env`);
    const filter = page.getByRole("textbox", { name: "Filter variables" });
    await filter.fill("no-such-variable");
    await page.getByRole("heading", { name: "No variables match “no-such-variable”" }).waitFor();
    const clear = page.getByRole("button", { name: "Clear filters" });
    for (let presses = 0; presses < 10 && !(await clear.evaluate((element) => element === document.activeElement)); presses++) {
      await page.keyboard.press("Tab");
    }
    assert.ok(await clear.evaluate((element) => element === document.activeElement), "env: Tab does not reach Clear filters");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: /^No variables match/ }).waitFor({ state: "detached" });
    assert.equal(await filter.inputValue(), "");
    assert.ok(await page.getByRole("list").first().isVisible(), "env: the variables do not show again");
  } finally {
    await browser.close();
  }
});

test("failed Console search fits its actions and retries the same query on touch", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" });
  await page.context().addCookies([{ name: "playground-fail", value: "sections=503", url: origin }]);
  await page.goto(`${origin}/_vitehub/`);
  await page.getByRole("heading", { name: "Could not load sections" }).waitFor();
  await page.keyboard.press("/");
  const dialog = page.getByRole("dialog");
  const input = dialog.getByLabel("Search the Console");
  await dialog.getByRole("alert").getByText("Some Console results are unavailable").waitFor();
  await dialog.getByRole("option").filter({ hasText: "Toggle theme" }).waitFor();
  const field = await input.boundingBox();
  await input.fill("data");
  await dialog.getByRole("option").first().waitFor({ state: "hidden" });
  assert.ok((await dialog.boundingBox()).height < 330);
  assert.equal((await input.boundingBox()).y, field.y);
  await page.context().clearCookies();
  await dialog.getByRole("button", { name: "Try again" }).tap();
  await dialog.getByRole("option").filter({ hasText: /database/i }).first().waitFor();
  assert.equal(await dialog.getByRole("alert").count(), 0);
  assert.equal(await input.inputValue(), "data");
  assert.ok(await input.evaluate(element => element === document.activeElement));
});
