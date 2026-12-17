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
    const tools = views.getByRole("button", { name: "Tools", exact: true });
    const doctor = views.getByRole("button", { name: /^Doctor/ });
    const household = page.getByRole("radio", { name: "household" });
    await household.click();
    assert.match(await doctor.innerText(), /\d+\s+findings/);
    assert.equal(await page.getByRole("tablist", { name: "Tool views" }).count(), 0);
    await doctor.press("Enter");
    assert.equal(await doctor.getAttribute("aria-current"), "page");
    assert.equal(new URL(page.url()).searchParams.get("tab"), "doctor");
    assert.equal(await household.isVisible(), false);
    const list = page.getByRole("region", { name: "Tool list compatibility" });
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
    await tools.press("Enter");
    assert.equal(await tools.getAttribute("aria-current"), "page");
    assert.ok(await household.isChecked());
    assert.equal(new URL(page.url()).searchParams.get("item"), "get_finances");
    assert.equal(new URL(page.url()).hash, "");

    await page.getByRole("group", { name: "Run as" }).getByRole("button", { name: "Lucía Romero" }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();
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
    assert.deepEqual(requests.map(request => request.operation), ["mcp-client.list", "mcp-client.items", "mcp-client.call", "mcp-client.call"]);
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
    await report.getByRole("button", { name: "Try again" }).click();
    await report.getByRole("region", { name: "Tool list compatibility" }).waitFor();
    assert.deepEqual(requests.filter(({ operation }) => operation === "mcp-client.items").map(({ input }) => input.kind), ["tools", "tools"]);
    assert.equal(requests.some(({ operation }) => operation === "mcp-client.call"), false);

    await page.goto(`${origin}${accountPath}?connection=mcp_sam&tab=doctor`);
    await page.getByRole("button", { name: "Sign in again" }).waitFor();
    assert.deepEqual(await page.getByLabel("Connection views").getByRole("button").allInnerTexts(), ["Server"]);
  }
  finally {
    await browser.close();
  }
});

test("the bundled explorer filters tools on mobile and uses the selected account for templates and prompts", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { height: 844, width: 390 } });
    const requests = recordRequests(page);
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
    assert.equal(requests.some(request => request.operation === "mcp-client.call"), false);
    assert.equal(await page.getByText("Trust this project?").count(), 0);

    await page.getByRole("button", { name: "Choose view, Tools" }).click();
    const doctor = page.getByRole("menuitem", { name: "Doctor" });
    await doctor.waitFor();
    assert.deepEqual((await page.getByRole("menuitem").allInnerTexts()).slice(-2), ["Server", "Doctor"]);
    await doctor.click();
    await page.getByRole("region", { name: "Tool list compatibility" }).waitFor();
    await page.getByRole("button", { name: "Choose view, Doctor" }).click();
    await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
    await page.getByRole("button", { name: "Run", exact: true }).waitFor();
    assert.deepEqual(requests.map(({ operation }) => operation), ["mcp-client.list", "mcp-client.items"]);

    await page.setViewportSize({ height: 900, width: 1440 });
    const views = page.getByLabel("Connection views");
    await views.getByText("Resources", { exact: true }).click();
    await page.getByRole("button", { name: /ledger:.*accounts/ }).click();
    const uri = page.getByRole("textbox", { name: "URI" });
    assert.equal(await uri.inputValue(), "ledger://accounts/{id}");
    await uri.fill("ledger://accounts/joint");
    await page.getByRole("button", { name: "Read", exact: true }).click();
    await page.locator("article").getByText(/Signed in as/).first().waitFor();
    const account = requests.find(request => request.operation === "mcp-client.items").input.id;
    assert.deepEqual(requests.find(request => request.operation === "mcp-client.read").input, { id: account, uri: "ledger://accounts/joint" });

    await views.getByText("Prompts", { exact: true }).click();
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
    await page.getByRole("button", { name: "Run", exact: true }).waitFor();
    await switcher.click();
    await connections.getByRole("button", { name: /Lucía Romero/ }).click();
    await page.getByRole("button", { name: /get_finances/ }).waitFor();
    assert.equal(new URL(page.url()).searchParams.has("item"), false);

    const start = requests.length;
    await page.getByRole("button", { name: "Choose view, Tools" }).click();
    await page.getByRole("menuitem", { name: "Skills" }).click();
    const skill = page.getByRole("button", { name: /Monthly review.*skill:\/\// });
    await skill.waitFor();
    assert.equal(await page.getByText("Your profile").count(), 0);
    await page.getByLabel("Filter skills").fill("monthly");
    await skill.press("Enter");
    await page.getByRole("button", { name: "Read", exact: true }).click();
    await page.getByRole("article").getByText(/Ask which month to review/).waitFor();
    assert.deepEqual(requests.slice(start).map(({ m, a }) => [m, a[0]]), [
      ["mcp-client.items", { id: "mcp_lucia", kind: "resources" }],
      ["mcp-client.read", { id: "mcp_lucia", uri: "skill://monthly-review/SKILL.md" }],
    ]);
    await page.getByRole("button", { name: /All skills/ }).press("Enter");
    assert.ok(await skill.evaluate(button => button === document.activeElement));

    await switcher.click();
    await connections.getByRole("button", { name: /docs.example.com/ }).click();
    await page.getByRole("button", { name: /search_docs/ }).waitFor();
    await page.setViewportSize({ height: 900, width: 1440 });
    const views = page.getByRole("navigation", { name: "Connection views" });
    await views.waitFor();
    assert.deepEqual((await views.getByRole("button").allInnerTexts()).map(label => label.split(/\s/)[0]), ["Tools", "Server", "Doctor"]);
  }
  finally {
    await browser.close();
  }
});
