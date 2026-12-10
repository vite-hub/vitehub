import { describe, expect, it } from "vitest";

import { cloudflareBuilder } from "../src/drivers/cloudflare-builder.ts";

import type { EmailMessage } from "../src/types.ts";

const base: EmailMessage = { from: "hello@example.com", subject: "Hi", text: "Hello", to: "maxi@example.com" };

describe("Cloudflare structured builder limits", () => {
  it.each([
    ["more than one replyTo address", { replyTo: ["a@example.com", "b@example.com"] }],
    ["a Message-ID header", { headers: { "message-id": "<id@example.com>" } }],
    ["an HTTP List-Unsubscribe header", { headers: { "List-Unsubscribe": "<https://example.com/u>" } }],
    ["a List-Unsubscribe-Post header", { headers: { "List-Unsubscribe-Post": "list-unsubscribe=one-click" } }],
  ] as const)("rejects %s", (_name, extra) => {
    expect(() => cloudflareBuilder({ ...base, ...extra })).toThrowError(expect.objectContaining({ code: "INVALID_OPTIONS" }));
  });

  it("keeps a mailto List-Unsubscribe header", () => {
    expect(cloudflareBuilder({ ...base, headers: { "List-Unsubscribe": "<mailto:u@example.com>" } }).headers).toEqual({ "List-Unsubscribe": "<mailto:u@example.com>" });
  });
});
