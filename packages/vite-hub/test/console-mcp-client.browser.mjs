import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const origin = process.env.CONSOLE_TEST_URL ?? "http://localhost:5173";
const accountPath = "/_vitehub/mcp-client";

function recordRequests(page) {
  const requests = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/mcp-client/")) requests.push({ operation: pathname.slice("/api/mcp-client/".length), input: request.postDataJSON() });
  });
  return requests;
}

test("the account MCP client opens the OAuth connection selected by its callback", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const completions = [];
    await page.route("**/api/mcp-client/mcp-client.complete", async (route) => {
      const response = await route.fetch();
      completions.push({ input: route.request().postDataJSON(), ok: response.ok(), reply: await response.json() });
      await route.fulfill({ response });
    });

    await page.goto(`${origin}${accountPath}`);
    const switcher = page.getByRole("button", { name: /Switch connection/ });
    await switcher.click();
    await page.getByRole("button", { name: "Add an account" }).first().click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.waitForURL(url => url.pathname === accountPath && url.searchParams.has("connection"));
    assert.ok(completions[0].ok);
    assert.equal(new URL(page.url()).searchParams.get("connection"), completions[0].reply.output.id);
    await switcher.click();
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

test("Doctor checks the tool list and each account's result without rerunning the tool", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const requests = recordRequests(page);

    await page.goto(`${origin}${accountPath}?item=get_finances`);
    const views = page.getByRole("navigation", { name: "Connection views" });
    const tools = views.getByRole("button", { name: "get_finances", exact: true });
    const doctor = views.getByRole("button", { name: /^Doctor/ });
    const household = page.getByRole("radio", { name: "household" });
    await page.getByRole("button", { name: /Optional arguments/ }).click();
    await household.click();
    assert.equal(await page.getByRole("tablist", { name: "Tool views" }).count(), 0);
    await page.getByRole("button", { name: /findings in Doctor/ }).press("Enter");
    assert.equal(await doctor.getAttribute("aria-current"), "page");
    assert.equal(new URL(page.url()).searchParams.get("tab"), "doctor");
    assert.equal(await household.isVisible(), false);
    const list = page.getByRole("region", { name: "Tool list compatibility" });
    assert.equal(await list.getByLabel("Filter by tool").inputValue(), "get_finances");
    await list.getByLabel("Filter by client").selectOption("codex");
    await list.getByRole("button", { name: /All findings/ }).waitFor();
    await list.getByLabel("Search findings").fill("no such finding");
    await list.getByText("No matching findings.").waitFor();
    await views.getByRole("button", { name: "Token cost" }).click();
    await page.getByRole("region", { name: "Tool costs" }).getByText("get_finances").waitFor();
    await tools.press("Enter");
    assert.equal(await tools.getAttribute("aria-current"), "page");
    assert.ok(await household.isChecked());
    assert.equal(new URL(page.url()).searchParams.get("item"), "get_finances");
    assert.equal(new URL(page.url()).hash, "");

    await page.getByRole("group", { name: "Run as" }).getByRole("button", { name: "Lucía Romero" }).click();
    await page.getByRole("button", { name: "Run tool", exact: true }).click();
    await page.getByText(/Lucía card/).first().waitFor();
    await doctor.click();
    const answers = page.getByRole("region", { name: "Doctor" }).getByRole("article");
    for (const person of ["Maxi García", "Lucía Romero"]) {
      const report = answers.filter({ hasText: person }).getByRole("region", { name: "Result compatibility" });
      await report.getByText(/VS Code gives/).waitFor();
      assert.equal(await report.getByText(/Claude Code size check incomplete/).isVisible(), person === "Lucía Romero");
    }
    await tools.click();
    assert.ok(await household.isChecked());
    await page.getByText(/Maxi savings/).first().waitFor();
    await page.getByText(/Lucía card/).first().waitFor();
    await views.getByRole("button", { name: "Token cost" }).click();
    await page.getByRole("tab", { name: "Output" }).click();
    await page.getByText(/output tokens across/).waitFor();
    assert.deepEqual(requests.filter(request => request.operation === "mcp-client.items").map(request => request.input.kind), ["tools", "prompts", "resources", "resource-templates"]);
    assert.equal(requests.filter(request => request.operation === "mcp-client.call").length, 2);
  }
  finally {
    await browser.close();
  }
});

test("Doctor opens directly and can retry a failed tool list without running a tool", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const requests = recordRequests(page);
    let fail = true;
    await page.route("**/api/mcp-client/*", (route) => {
      if (!fail || !route.request().url().endsWith("/mcp-client.items")) return route.continue();
      fail = false;
      return route.fulfill({ status: 503, body: "Server unavailable" });
    });
    await page.goto(`${origin}${accountPath}?tab=doctor`);
    const report = page.getByRole("region", { name: "Doctor" });
    await page.getByRole("button", { name: "monthly-review", exact: true }).waitFor();
    await page.getByRole("button", { name: "Try again" }).click();
    await report.getByRole("region", { name: "Tool list compatibility" }).waitFor();
    assert.deepEqual(requests.filter(({ operation }) => operation === "mcp-client.items").map(({ input }) => input.kind), ["tools", "prompts", "resources", "resource-templates", "tools"]);
    assert.equal(requests.some(({ operation }) => operation === "mcp-client.call"), false);

    await page.goto(`${origin}${accountPath}?connection=mcp_sam&tab=doctor`);
    await page.getByRole("button", { name: "Sign in again" }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Doctor/ }).count(), 0);
  }
  finally {
    await browser.close();
  }
});

test("the MCP rail fits a phone and uses the selected account for templates and prompts", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { height: 844, width: 390 } });
    const requests = recordRequests(page);
    await page.goto(`${origin}${accountPath}?item=get_finances`);
    const menu = page.getByRole("button", { name: "Open MCP navigation" });
    await menu.click();
    await page.getByRole("button", { name: "get_finances", exact: true }).press("Enter");
    await page.getByRole("button", { name: "Run tool", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
    await menu.click();
    await page.getByRole("button", { name: /^Doctor/ }).click();
    await page.getByRole("region", { name: "Tool list compatibility" }).waitFor();
    assert.equal(requests.some(request => request.operation === "mcp-client.call"), false);

    await page.setViewportSize({ height: 900, width: 1440 });
    await page.getByRole("button", { name: /ledger:.*accounts/ }).click();
    const uri = page.getByRole("textbox", { name: "URI" });
    assert.equal(await uri.inputValue(), "ledger://accounts/{id}");
    await uri.fill("ledger://accounts/joint");
    await page.getByRole("button", { name: "Read", exact: true }).click();
    await page.locator("article").getByText(/Signed in as/).first().waitFor();
    const account = requests.find(request => request.operation === "mcp-client.items").input.id;
    assert.deepEqual(requests.find(request => request.operation === "mcp-client.read").input, { id: account, uri: "ledger://accounts/joint" });

    await page.getByRole("button", { name: /monthly_summary/ }).click();
    await page.getByRole("textbox", { name: /Month/ }).fill("2026-10");
    await page.getByRole("button", { name: "Get prompt" }).click();
    await page.locator("article").getByText(/spending for 2026-10/).first().waitFor();
    assert.deepEqual(requests.find(request => request.operation === "mcp-client.prompt").input, { arguments: { month: "2026-10" }, id: account, name: "monthly_summary" });
  }
  finally {
    await browser.close();
  }
});

test("Skills reads only the selected account's skill files and follows server capabilities", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { height: 844, width: 390 } });
    const requests = recordRequests(page);
    const switcher = page.getByRole("button", { name: /Switch connection/ });
    const connections = page.getByRole("complementary", { name: "MCP connections" });
    await page.goto(`${origin}${accountPath}?item=get_finances`);
    await page.getByRole("button", { name: "Run tool", exact: true }).waitFor();
    const menu = page.getByRole("button", { name: "Open MCP navigation" });
    await menu.click();
    await switcher.click();
    await connections.getByRole("button", { name: /Lucía Romero/ }).click();
    await menu.click();
    const skill = page.getByRole("button", { name: "monthly-review", exact: true });
    await skill.press("Enter");
    await page.getByRole("article").getByText(/Ask which month to review/).first().waitFor();
    assert.deepEqual(requests.filter(({ operation }) => operation === "mcp-client.read").map(({ input }) => input), [
      { id: "mcp_lucia", uri: "skill://monthly-review/SKILL.md" },
    ]);
    assert.equal(requests.some(request => request.operation === "mcp-client.call"), false);

    await menu.click();
    await switcher.click();
    await connections.getByRole("button", { name: /docs.example.com/ }).click();
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.getByRole("button", { name: /search_docs/ }).waitFor();
    assert.equal(await skill.count(), 0);
    await page.keyboard.press("Control+k");
    await page.getByPlaceholder("Search tools, prompts, skills and resources…").fill("search_docs");
    await page.getByRole("option", { name: /search_docs/ }).click();
    assert.equal(new URL(page.url()).searchParams.get("item"), "search_docs");
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    assert.equal(requests.some(request => request.operation === "mcp-client.disconnect"), false);
  }
  finally {
    await browser.close();
  }
});

test("project search opens an MCP prompt and exposes the response and request", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const requests = recordRequests(page);
    await page.goto(`${origin}/_vitehub/mcp?item=get_finances`);
    await page.getByRole("button", { name: "monthly_summary", exact: true }).waitFor();
    await page.locator(".vitehub-sidebar__search").first().click();
    await page.getByLabel("Search the Console", { exact: true }).fill("monthly_summary");
    await page.getByRole("option", { name: /monthly_summary/ }).first().click();
    await page.getByRole("textbox", { name: /Month/ }).fill("2026-10");
    await page.getByRole("button", { name: "Get prompt" }).click();
    await page.getByRole("article").getByText(/spending for 2026-10/).first().waitFor();
    await page.getByRole("tab", { name: "JSON", exact: true }).click();
    await page.getByRole("button", { name: "Pretty JSON" }).click();
    const panel = page.getByRole("tabpanel").filter({ visible: true }).first();
    assert.match(await panel.innerText(), /spending for 2026-10/);
    await page.getByRole("tab", { name: "Request" }).click();
    assert.match(await panel.innerText(), /2026-10/);
    assert.equal(requests.filter(request => request.operation === "mcp-client.prompt").length, 1);
    assert.equal(requests.some(request => request.operation === "mcp-client.call"), false);
  }
  finally {
    await browser.close();
  }
});
