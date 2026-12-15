import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const origin = process.env.CONSOLE_TEST_URL ?? "http://localhost:5173";
const accountPath = "/_vitehub/mcp-client";

test("the account MCP client opens the OAuth connection selected by its callback", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const completions = [];
    await page.route("**/api/mcp-client", async (route) => {
      const call = route.request().postDataJSON();
      if (call.m !== "mcp-client.complete") return route.continue();
      const response = await route.fetch();
      completions.push({ input: call.a[0], ok: response.ok(), reply: await response.json() });
      await route.fulfill({ response });
    });

    await page.goto(`${origin}${accountPath}`);
    await page.getByRole("button", { name: "Add an account" }).first().click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.waitForURL(url => url.pathname === accountPath && url.searchParams.has("connection"));
    assert.ok(completions[0].ok);
    assert.equal(new URL(page.url()).searchParams.get("connection"), completions[0].reply.r.id);
    const current = page.getByRole("complementary", { name: "MCP connections" }).locator("button[aria-current=true]");
    await current.filter({ hasText: "Sam Rivera" }).waitFor();
    assert.equal(completions.length, 1);
    assert.equal(completions[0].input.code, "playground");

    await page.goto(`${origin}${accountPath}/callback?code=playground&state=unknown`);
    await page.getByRole("alert").getByText("Couldn't finish the sign-in").waitFor();
    assert.equal(completions.length, 2);
  }
  finally {
    await browser.close();
  }
});

test("the MCP client checks the tool list and each account's result without extra calls", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const operations = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/mcp-client") operations.push(request.postDataJSON().m);
    });

    await page.goto(`${origin}${accountPath}?item=get_finances`);
    const list = page.locator("details").filter({ hasText: "Tool list compatibility" });
    await list.locator("summary").click();
    assert.match(await list.innerText(), /≈[\d,]+ Claude tokens/);
    await list.getByLabel("Filter by MCP client").click();
    await page.getByRole("option", { name: "Codex", exact: true }).click();
    await list.getByText(/Codex drops/).waitFor();
    assert.equal(await list.getByRole("link", { name: "MCP0008" }).count(), 1);
    assert.doesNotMatch(await list.innerText(), /Copilot Studio/);
    await list.locator("summary").click();

    await page.getByRole("group", { name: "Run as" }).getByRole("button", { name: "Lucía Romero" }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();
    const results = page.locator("article details").filter({ hasText: "Result compatibility" });
    await results.nth(1).waitFor();
    await results.first().locator("summary").click();
    await results.first().getByText(/VS Code gives/).waitFor();
    assert.deepEqual(operations, ["mcp-client.list", "mcp-client.items", "mcp-client.call", "mcp-client.call"]);
  }
  finally {
    await browser.close();
  }
});
