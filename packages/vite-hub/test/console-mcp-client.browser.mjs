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
    page.on("request", (request) => {
      if (new URL(request.url()).pathname !== "/api/mcp-client") return;
      const call = request.postDataJSON();
      if (call.m === "mcp-client.complete") completions.push(call.a[0]);
    });

    await page.goto(`${origin}${accountPath}`);
    await page.getByRole("button", { name: "Add an account" }).first().click();
    const [completion] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === "/api/mcp-client" && response.request().postDataJSON().m === "mcp-client.complete"),
      page.getByRole("button", { name: "Continue", exact: true }).click(),
    ]);
    assert.ok(completion.ok());
    const { r: connection } = await completion.json();
    await page.waitForURL(`${origin}${accountPath}?connection=${connection.id}`);
    const current = page.getByRole("complementary", { name: "MCP connections" }).locator("button[aria-current=true]");
    await current.filter({ hasText: "Sam Rivera" }).waitFor();
    assert.equal(completions.length, 1);
    assert.equal(completions[0].code, "playground");

    await page.goto(`${origin}${accountPath}/callback?code=playground&state=unknown`);
    await page.getByRole("alert").getByText("Couldn't finish the sign-in").waitFor();
    assert.equal(completions.length, 2);
  }
  finally {
    await browser.close();
  }
});
