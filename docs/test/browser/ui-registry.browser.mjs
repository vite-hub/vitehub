import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4870";

test("the registry follows the framework in the URL and remembers the reader's choice", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(60000);
  const registry = page.getByRole("region", { name: "Registry example" });
  await page.goto(`${base}/docs/ui/installation?framework=react`);
  await registry.getByText(/ButtonExample\.tsx$/).waitFor();
  assert.match(await registry.innerText(), /shadcn@.*@vitehub\/example-button/);
  assert.match(await registry.innerText(), /vitehub.dev\/r\/react\//);
  assert.doesNotMatch(await registry.innerText(), /shadcn-vue/);
  await registry.getByText("API names", { exact: true }).click();
  assert.match(await registry.innerText(), /children/);
  await registry.getByRole("tab", { name: "Vue" }).click();
  await registry.getByText(/ButtonExample\.vue$/).waitFor();
  assert.match(await registry.innerText(), /shadcn-vue@.*@vitehub\/example-button/);
  assert.match(await registry.innerText(), /default/);
  await registry.getByRole("tab", { name: "Svelte" }).click();
  await registry.getByText(/ButtonExample\.svelte$/).waitFor();
  assert.match(await registry.innerText(), /shadcn-svelte@.*\/r\/svelte\/example-button.json/);
  assert.equal(new URL(page.url()).searchParams.get("framework"), "svelte");
  await registry.getByLabel("Component").selectOption("chat");
  const disclosure = registry.getByText("Show install command", { exact: false });
  await disclosure.waitFor();
  assert.match(await disclosure.innerText(), /@vite-hub\/ui >0\.17\.1 <1\.0\.0/);
  const command = registry.getByText(/shadcn-svelte@.*\/r\/svelte\/example-chat.json/);
  assert.equal(await command.isVisible(), false);
  await disclosure.click();
  await command.waitFor();
  const slots = registry.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Chat", exact: true }) }).locator("td").last();
  assert.match(await slots.innerText(), /\bactivity\b/);
  assert.doesNotMatch(await slots.innerText(), /\bstatus\b/);
  await page.goto(`${base}/docs/ui/copy-button`);
  await registry.getByText(/CopyButtonExample\.svelte$/).waitFor();
  await registry.getByText("API names", { exact: true }).click();
  assert.match(await registry.innerText(), /onCopy/);
  assert.match(await registry.innerText(), /value/);
});

test("every registry example shows the files distributed for the selected framework", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${base}/docs/ui/installation`);
  const registry = page.getByRole("region", { name: "Registry example" });
  await registry.getByText(/ButtonExample\.vue$/).waitFor();
  const select = registry.getByLabel("Component");
  const names = await select.locator("option").allTextContents();
  assert.ok(names.includes("button"));
  for (const framework of ["Vue", "React", "Svelte"]) {
    await registry.getByRole("tab", { name: framework }).click();
    const prefix = framework === "Vue" ? "/r/" : `/r/${framework.toLowerCase()}/`;
    const { items } = await (await page.request.get(`${base}${prefix}registry.json`)).json();
    const examples = items.filter(item => item.name.startsWith("example-"));
    const available = examples.map(item => item.name.slice(8)).sort();
    if (framework === "Vue") assert.deepEqual(names, available);
    for (const name of names.filter(name => !available.includes(name))) {
      await select.selectOption(name);
      await registry.getByText(/Vue only/).waitFor();
    }
    for (const { name } of examples) {
      const { files } = await (await page.request.get(`${base}${prefix}${name}.json`)).json();
      await select.selectOption(name.slice(8));
      await registry.getByText(files[0].path ?? files[0].target, { exact: true }).waitFor();
      assert.deepEqual(await registry.locator("details[data-file] pre code").allTextContents(), files.map(file => file.content), `${framework} ${name}`);
    }
    t.diagnostic(`${framework} checked ${examples.length} examples`);
  }
});
