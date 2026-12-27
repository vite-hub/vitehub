import { describe, expect, it } from "vitest";

import { checkWebhookUrl, outsideHosts, resolveWebhookUrl } from "../src/url-guard.ts";

const reasonFor = async (url: string, hosts?: string[]) =>
  (await checkWebhookUrl(url, hosts && { hosts }))[0]?.message;

describe("checkWebhookUrl address ranges", () => {
  it.each([
    ["172.16.0.1", "a private address"],
    ["172.31.255.255", "a private address"],
    ["192.168.1.1", "a private address"],
    ["100.64.0.1", "a shared or cloud metadata address"],
    ["100.127.255.255", "a shared or cloud metadata address"],
    ["0.0.0.0", "an unspecified address"],
    ["192.0.0.8", "a reserved address"],
    ["198.18.0.1", "a reserved address"],
    ["198.19.255.255", "a reserved address"],
    ["224.0.0.1", "a multicast or reserved address"],
    ["255.255.255.255", "a multicast or reserved address"],
    ["[::]", "an unspecified address"],
    ["[ff02::1]", "a multicast address"],
    ["[fc00::1]", "a private address"],
    ["[febf::1]", "a link-local address"],
    ["[::ffff:10.0.0.1]", "a private address"],
    ["[64:ff9b::7f00:1]", "a loopback address"],
    ["[::808:808]", "a deprecated IPv4-compatible address"],
  ])("refuses %s as %s", async (host, reason) => {
    expect(await reasonFor(`https://${host}/hook`)).toContain(`it names ${reason}`);
  });

  it.each([
    "172.15.255.255",
    "172.32.0.1",
    "192.167.1.1",
    "192.169.1.1",
    "100.63.255.255",
    "100.128.0.1",
    "169.253.1.1",
    "192.0.1.1",
    "198.17.255.255",
    "198.20.0.1",
    "223.255.255.255",
    "8.8.8.8",
    "[2606:4700:4700::1111]",
    "[fec0::1]",
    "[::ffff:808:808]",
    "[64:ff9b::808:808]",
  ])("passes the public address %s without a lookup", async (host) => {
    const [error, resolved] = await resolveWebhookUrl(`https://${host}/hook`);
    expect(error).toBeUndefined();
    expect(resolved?.url.hostname).toBe(host);
    expect(resolved?.addresses).toBeUndefined();
  });
});

describe("checkWebhookUrl names", () => {
  it("refuses what is not a URL", async () => {
    expect(await reasonFor("relay.t3.codes/hook")).toContain("it is not a URL");
    expect(await reasonFor("https://")).toContain("it is not a URL");
  });

  it("refuses localhost names, with a trailing dot or as a subdomain", async () => {
    for (const host of ["localhost.", "app.localhost", "APP.LOCALHOST."])
      expect(await reasonFor(`https://${host}/hook`), host).toContain(
        "it names a loopback address",
      );
  });

  it("refuses http even for a public address", async () => {
    expect(await reasonFor("http://8.8.8.8/hook")).toContain("it does not use https");
  });

  it("refuses a user name without a password", async () => {
    expect(await reasonFor("https://user@hooks.example.com/hook")).toContain(
      "user name or a password",
    );
  });

  it("matches allowed hosts in any case and with a trailing dot, but not their subdomains", () => {
    const outside = (url: string, hosts: string[]) => outsideHosts(new URL(url), hosts);
    expect(outside("https://hooks.example.com/hook", ["hooks.example.com"])).toBeUndefined();
    expect(outside("https://HOOKS.example.com./hook", ["Hooks.Example.com"])).toBeUndefined();
    expect(outside("https://a.hooks.example.com/hook", ["hooks.example.com"])).toBe(
      "its host is not hooks.example.com",
    );
    expect(outside("https://hooks.example.com/hook", ["a.example.com", "b.example.com"])).toBe(
      "its host is not a.example.com or b.example.com",
    );
    expect(outside("https://hooks.example.com/hook", [])).toBe("its host is not allowed");
  });

  it("checks the allowlist before the address, and an allowed host never excuses a private address", async () => {
    expect(await reasonFor("https://10.0.0.1/hook", ["10.0.0.1"])).toContain(
      "it names a private address",
    );
    expect(await reasonFor("https://10.0.0.1/hook", ["hooks.example.com"])).toContain(
      "its host is not hooks.example.com",
    );
    expect(await reasonFor("https://8.8.8.8./hook", ["8.8.8.8"])).toBeUndefined();
    expect(await reasonFor("https://a.hooks.example.com/hook", ["hooks.example.com"])).toContain(
      "its host is not hooks.example.com",
    );
  });
});
