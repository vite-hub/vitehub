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
    const toggle = list.locator(":scope > summary");
    await toggle.click();
    assert.match(await list.innerText(), /≈[\d,]+ Claude tokens/);
    await list.getByRole("button", { name: "Clients", exact: true }).click();
    await list.getByLabel("Filter client comparison").selectOption("codex");
    const matrix = list.getByRole("region", { name: "Client comparison" });
    await matrix.getByRole("button", { name: /get_finances in Codex/ }).click();
    await matrix.getByText(/Codex drops/).waitFor();
    assert.equal(await matrix.getByRole("link", { name: /MCP0008/ }).count(), 1);
    assert.doesNotMatch(await matrix.innerText(), /Copilot Studio/);
    await list.getByRole("button", { name: "Token cost" }).click();
    await list.getByRole("region", { name: "Tool costs" }).getByText("get_finances").waitFor();
    await toggle.click();
    assert.equal(new URL(page.url()).searchParams.get("item"), "get_finances");
    assert.equal(new URL(page.url()).hash, "");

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

test("the bundled explorer filters tools on mobile and uses the selected account for templates and prompts", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { height: 844, width: 390 } });
    const requests = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/mcp-client") requests.push(request.postDataJSON());
    });
    await page.goto(`${origin}${accountPath}?item=get_finances`);
    await page.getByRole("button", { name: /All tools/ }).click();
    await page.getByLabel("Filter tools").fill("finance");
    const tool = page.getByRole("button", { name: /get_finances/ });
    await tool.press("Enter");
    const back = page.getByRole("button", { name: /All tools/ });
    await back.waitFor();
    assert.equal(await back.evaluate(button => button === document.activeElement), true);
    await back.press("Enter");
    await tool.waitFor();
    assert.equal(await tool.evaluate(button => button === document.activeElement), true);
    await tool.press("Enter");
    await page.getByRole("button", { name: "Run", exact: true }).waitFor();
    assert.equal(requests.some(request => request.m === "mcp-client.call"), false);
    assert.equal(await page.getByText("Trust this project?").count(), 0);

    await page.setViewportSize({ height: 900, width: 1440 });
    const views = page.getByLabel("Connection views");
    await views.getByText("Resources", { exact: true }).click();
    await page.getByRole("button", { name: /ledger:.*accounts/ }).click();
    const uri = page.getByRole("textbox", { name: "URI" });
    assert.equal(await uri.inputValue(), "ledger://accounts/{id}");
    await uri.fill("ledger://accounts/joint");
    await page.getByRole("button", { name: "Read", exact: true }).click();
    await page.locator("article").getByText(/Signed in as/).first().waitFor();
    const account = requests.find(request => request.m === "mcp-client.items").a[0].id;
    assert.deepEqual(requests.find(request => request.m === "mcp-client.read").a[0], { id: account, uri: "ledger://accounts/joint" });

    await views.getByText("Prompts", { exact: true }).click();
    await page.getByRole("button", { name: /monthly_summary/ }).click();
    await page.getByRole("textbox", { name: /Month/ }).fill("2026-10");
    await page.getByRole("button", { name: "Get prompt" }).click();
    await page.locator("article").getByText(/spending for 2026-10/).first().waitFor();
    assert.deepEqual(requests.find(request => request.m === "mcp-client.prompt").a[0], { arguments: { month: "2026-10" }, id: account, name: "monthly_summary" });
  }
  finally {
    await browser.close();
  }
});
