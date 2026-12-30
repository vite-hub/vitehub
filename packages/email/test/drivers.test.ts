import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import resend from "../src/drivers/resend.ts";
import { emailProviderError } from "../src/provider.ts";
import {
  abortableFetch,
  createCloudflare,
  createResend,
  driverContext,
  failingStreamResponse,
  okJsonFetch,
} from "./support/drivers.ts";
import { stubGlobal, useFakeTimers } from "./support/env.ts";

import type { EmailMessage } from "../src/types.ts";
import type { ResendEmailDriverOptions } from "../src/drivers/resend.ts";

const message: EmailMessage = {
  attachments: [{ content: new Uint8Array([1, 2, 3]), filename: "report.bin" }],
  from: { email: "hello@example.com", name: "ViteHub" },
  headers: { "X-Trace-Id": "trace-1" },
  html: "<p>Hello</p>",
  replyTo: "support@example.com",
  subject: "Welcome",
  text: "Hello",
  to: ["maxi@example.com"],
};

const context = driverContext();

async function expectResendRejected(
  input: Partial<EmailMessage> | null,
  expected: Record<string, unknown> = { code: "INVALID_OPTIONS", driver: "resend" },
  sendContext = context,
) {
  const { driver, request } = createResend();
  const payload = input === null ? (null as never) : { ...message, ...input };
  await expect(driver.send(payload, sendContext)).resolves.toMatchObject([expected, undefined]);
  expect(request).not.toHaveBeenCalled();
}

async function expectCloudflareRejected(
  input: Partial<EmailMessage>,
  expected: Record<string, unknown> = { code: "INVALID_OPTIONS", driver: "cloudflare" },
  options: { checkEmailMessage?: boolean; sendContext?: typeof context } = {},
) {
  const { EmailMessage, driver, send } = createCloudflare();
  await expect(driver.send({ ...message, ...input }, options.sendContext ?? context)).resolves.toMatchObject([expected, undefined]);
  if (options.checkEmailMessage) expect(EmailMessage).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
}

const ambiguousOneClickMessages: Pick<EmailMessage, "headers" | "unsubscribe">[] = [
  {
    headers: {
      "List-Unsubscribe": "<https://example.com/unsubscribe>, <https://example.com/other>",
    },
    unsubscribe: { url: "https://example.com/unsubscribe" },
  },
  {
    headers: {
      "List-Unsubscribe": "<https://example.com/unsubscribe>, <http://example.com/other>",
    },
    unsubscribe: { url: "https://example.com/unsubscribe" },
  },
  {
    headers: {
      "List-Unsubscribe": "<https://example.com/unsubscribe>",
      "LIST-UNSUBSCRIBE-POST": "List-Unsubscribe=One-Click",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    unsubscribe: { url: "https://example.com/unsubscribe" },
  },
  {
    headers: {
      "List-Unsubscribe": "<http://example.com/unsubscribe>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    unsubscribe: { oneClick: false, url: "http://example.com/unsubscribe" },
  },
];

describe("Resend Email driver", () => {
  it("rejects idempotencyKey together with delay", async () => {
    await expectResendRejected({ delay: "1h", idempotencyKey: "send-1" }, { code: "INVALID_OPTIONS" });
  });

  it("sends a keyed message of a batch on its own with its key", async () => {
    const { driver, request } = createResend();
    await driver.sendBatch!([{ ...message, idempotencyKey: "send-1" }], context);
    const [url, init = {}] = request.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers).toMatchObject({ "Idempotency-Key": "send-1" });
  });

  it("dispatches non-batchable Resend messages with bounded concurrency and preserves index order", async () => {
    let active = 0;
    let peak = 0;
    const { driver } = createResend(async (_url, init) => {
      active++;
      peak = Math.max(peak, active);
      const parsed = JSON.parse(String(init?.body)) as { subject: string };
      await new Promise((resolve) => setTimeout(resolve, 15));
      active--;
      if (parsed.subject === "fail-2") return new Response(JSON.stringify({ message: "boom" }), { status: 500 });
      return new Response(JSON.stringify({ id: `id-${parsed.subject}` }), { status: 200 });
    });

    const messages: EmailMessage[] = [
      { ...message, subject: "ok-0" },
      { ...message, attachments: undefined, delay: "5m", subject: "ok-1" },
      { ...message, subject: "fail-2" },
      ...Array.from({ length: 9 }, (_, i) => ({ ...message, subject: `ok-${i + 3}` })),
    ];
    const result = await driver.sendBatch!(messages, context);

    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(5);
    expect(result.created.map((item) => [item.index, item.result.id])).toEqual([
      [0, "id-ok-0"],
      [1, "id-ok-1"],
      ...Array.from({ length: 9 }, (_, i) => [i + 3, `id-ok-${i + 3}`]),
    ]);
    expect(result.errors).toMatchObject([{ index: 2, error: { code: "NETWORK", status: 500 } }]);
  });

  it("stops dispatching queued non-batchable Resend messages on AbortSignal cancellation", async () => {
    const controller = new AbortController();
    let started = 0;
    const { driver } = createResend(async (_url, init) => {
      started++;
      const parsed = JSON.parse(String(init?.body)) as { subject: string };
      if (parsed.subject === "msg-0") {
        return new Response(JSON.stringify({ id: "id-0" }), { status: 200 });
      }
      return await new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(init.signal.reason ?? new DOMException("aborted", "AbortError"));
          return;
        }
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new DOMException("aborted", "AbortError")), { once: true });
      });
    });

    const messages = Array.from({ length: 12 }, (_, i) => ({ ...message, subject: `msg-${i}` }));
    const result = await driver.sendBatch!(messages, {
      ...context,
      onSettled: (index) => {
        if (index === 0) controller.abort();
      },
      signal: controller.signal,
    });

    expect(started).toBeLessThanOrEqual(5);
    expect(result.created.map((item) => item.index)).toEqual([0]);
    expect(result.errors).toHaveLength(11);
    expect(result.errors.every((item) => item.error.code === "CANCELLED" && item.error.retryable === false)).toBe(true);
    expect(result.errors.map((item) => item.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it("classifies AbortErrors from another realm as cancellations", async () => {
    const abortError = runInNewContext("Object.assign(new Error('aborted'), { name: 'AbortError' })");
    const { driver } = createResend(async () => { throw abortError; });
    await expect(driver.send(message, context)).resolves.toMatchObject([{ code: "CANCELLED" }, undefined]);
  });

  it("rejects inherited provider options", () => {
    const request = vi.fn();
    const options = Object.create({ apiKey: "re_secret", fetch: request }) as ResendEmailDriverOptions;
    expect(() => resend(options)).toThrow("apiKey is required");
    expect(request).not.toHaveBeenCalled();
  });

  it("ignores inherited optional provider options", async () => {
    const inheritedFetch = vi.fn();
    const request = okJsonFetch();
    stubGlobal("fetch", request);
    const options = Object.assign(
      Object.create({ endpoint: "https://inherited.example.test", fetch: inheritedFetch }),
      { apiKey: "re_secret" },
    ) as ResendEmailDriverOptions;
    await expect(resend(options).send(message, context)).resolves.toMatchObject([undefined, expect.anything()]);
    expect(request).toHaveBeenCalledWith("https://api.resend.com/emails", expect.any(Object));
    expect(inheritedFetch).not.toHaveBeenCalled();
  });

  it("uses the validated API key even if options mutate before delivery", async () => {
    const request = okJsonFetch();
    const options = { apiKey: "re_secret", fetch: request } as ResendEmailDriverOptions;
    const driver = resend(options);
    delete (options as Partial<ResendEmailDriverOptions>).apiKey;
    Object.setPrototypeOf(options, { apiKey: "re_inherited" });

    await expect(driver.send(message, context)).resolves.toMatchObject([undefined, expect.anything()]);
    expect(request).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({ headers: expect.objectContaining({ authorization: "Bearer re_secret" }) }),
    );
  });

  it("accepts fetch functions from another realm", async () => {
    const request = runInNewContext(
      "async () => new Response(JSON.stringify({ id: 'email-1' }), { status: 200 })",
      { Response },
    ) as typeof fetch;
    expect(request).not.toBeInstanceOf(Function);
    await expect(resend({ apiKey: "re_secret", fetch: request }).send(message, context)).resolves.toMatchObject([undefined, { driver: "resend", id: "email-1" }]);
  });

  it.each([
    ["wrong prefix", { apiKey: "secret" }, "apiKey must start with 're_'"],
    ["non-string", Object.assign({ apiKey: "re_secret" } as ResendEmailDriverOptions, { apiKey: 123 }), "apiKey must be a string"],
    ["invalid header character", { apiKey: "re_secret\n" }, "apiKey contains an invalid HTTP header character"],
  ] as const)("rejects invalid API key during configuration (%s)", (_label, options, expected) => {
    expect(() => resend(options)).toThrow(expected);
  });

  it.each([
    "",
    "not a url",
    "ftp://api.resend.com",
    "https://user:pass@api.resend.com",
    "https://api.resend.com?token=secret",
    "https://api.resend.com#proxy",
  ])("rejects an invalid endpoint during configuration", (endpoint) => {
    expect(() => resend({ apiKey: "re_secret", endpoint })).toThrow("endpoint must be a valid HTTP or HTTPS URL");
  });

  it("normalizes trailing slashes in the endpoint", async () => {
    const { driver, request } = createResend(undefined, { endpoint: "https://resend.example.test///" });
    await driver.send(message, context);
    expect(request).toHaveBeenCalledWith("https://resend.example.test/emails", expect.any(Object));
  });

  it("maps the portable message and returns the provider id", async () => {
    useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-26T12:00:00.000Z"));
    const { driver, jsonBody, request } = createResend(
      okJsonFetch({ id: "email-1" }, { headers: { "content-type": "application/json" } }),
    );

    await expect(driver.send({ ...message, delay: "1h", tags: [{ name: "kind", value: "welcome" }] }, context))
      .resolves.toMatchObject([undefined, { driver: "resend", id: "email-1" }]);
    const [url, init = {}] = request.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers).toMatchObject({ authorization: "Bearer re_secret" });
    expect(jsonBody()).toMatchObject({
      attachments: [{ content: "AQID", filename: "report.bin" }],
      from: '"ViteHub" <hello@example.com>',
      reply_to: ["support@example.com"],
      scheduled_at: "2026-08-26T13:00:00.000Z",
      tags: [{ name: "kind", value: "welcome" }],
      to: ["maxi@example.com"],
    });
  });

  it.each<[string, Pick<EmailMessage, "headers" | "metadata">, Record<string, string> | undefined]>([
    ["neither field", {}, undefined],
    ["empty headers", { headers: {} }, {}],
    ["empty metadata", { metadata: {} }, {}],
    ["both empty", { headers: {}, metadata: {} }, {}],
    ["headers only", { headers: { "X-Trace-Id": "trace-1" } }, { "X-Trace-Id": "trace-1" }],
    ["metadata only", { metadata: { Campaign: "welcome" } }, { "X-Metadata-Campaign": "welcome" }],
    ["headers with empty metadata", { headers: { "X-Trace-Id": "trace-1" }, metadata: {} }, { "X-Trace-Id": "trace-1" }],
    ["metadata with empty headers", { headers: {}, metadata: { Campaign: "welcome" } }, { "X-Metadata-Campaign": "welcome" }],
    ["headers and metadata", { headers: { "X-Trace-Id": "trace-1" }, metadata: { Campaign: "welcome" } }, { "X-Trace-Id": "trace-1", "X-Metadata-Campaign": "welcome" }],
    ["metadata overriding an exact header key", { headers: { "X-Metadata-Campaign": "custom" }, metadata: { Campaign: "metadata" } }, { "X-Metadata-Campaign": "metadata" }],
    [
      "case-sensitive keys and verbatim values",
      { headers: { "x-metadata-Campaign": "  custom  ", "X-Empty": "" }, metadata: { Campaign: 'Café "welcome"\nnext', campaign: "" } },
      { "x-metadata-Campaign": "  custom  ", "X-Empty": "", "X-Metadata-Campaign": 'Café "welcome"\nnext', "X-Metadata-campaign": "" },
    ],
  ])("serializes payload headers for %s", async (_name, fields, headers) => {
    const { driver, request } = createResend();
    await expect(driver.send({ from: "hello@example.com", subject: "Welcome", text: "Hello", to: "maxi@example.com", ...structuredClone(fields) }, context))
      .resolves.toMatchObject([undefined, { driver: "resend", id: "email-1" }]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ from: "hello@example.com", headers, subject: "Welcome", text: "Hello", to: ["maxi@example.com"] }));
  });

  it("encodes string attachments as UTF-8 base64", async () => {
    const { driver, jsonBody } = createResend();
    await driver.send({ ...message, attachments: [{ content: "hello", filename: "hello.txt" }] }, context);
    expect(jsonBody().attachments).toEqual([{ content: "aGVsbG8=", filename: "hello.txt" }]);
  });

  it.each([
    [{ html: "", text: "Hello" }, { html: "", text: "Hello" }],
    [{ html: "<p>Hello</p>", text: "" }, { html: "<p>Hello</p>", text: "" }],
  ])("preserves explicitly empty body alternatives", async (body, expected) => {
    const { driver, jsonBody } = createResend();
    await driver.send({ ...message, ...body }, context);
    expect(jsonBody()).toMatchObject(expected);
  });

  it("does not retry an ambiguous response body failure without idempotency", async () => {
    const { driver } = createResend(async () => failingStreamResponse(200));
    await expect(driver.send(message, context)).resolves.toMatchObject([{ code: "NETWORK", retryable: false }, undefined]);
  });

  it.each([
    [408, "TIMEOUT", false, undefined],
    [500, "NETWORK", false, undefined],
    [408, "TIMEOUT", true, "send-1"],
    [500, "NETWORK", true, "send-1"],
    [429, "RATE_LIMIT", true, undefined],
  ])("reports HTTP %i as %s with safe retryability", async (status, code, retryable, idempotencyKey) => {
    const { driver } = createResend(async () => new Response("{}", { status }));
    await expect(driver.send({ ...message, idempotencyKey }, context)).resolves.toMatchObject([{ code, retryable }, undefined]);
  });

  it.each([
    [401, "AUTH", false],
    [429, "RATE_LIMIT", true],
    [500, "NETWORK", false],
  ] as const)("preserves HTTP %i as %s when reading the error body fails", async (status, code, retryable) => {
    const { driver } = createResend(async () => failingStreamResponse(status));
    await expect(driver.send(message, context)).resolves.toMatchObject([{ code, retryable, status }, undefined]);
  });

  it("omits empty optional recipient lists", async () => {
    const { driver, jsonBody } = createResend();
    await driver.send({ ...message, bcc: [], cc: [], replyTo: [] }, context);
    expect(jsonBody()).not.toMatchObject({ bcc: [], cc: [], reply_to: [] });
  });

  it("rejects empty attachment filenames before fetch", async () => {
    await expectResendRejected({ attachments: [{ content: "hello", filename: "  " }] }, { code: "INVALID_OPTIONS" });
  });

  it.each(["", "   "])("rejects an empty attachment content type %j before fetch", async (contentType) => {
    await expectResendRejected({ attachments: [{ content: "hello", contentType, filename: "report.txt" }] });
  });

  it.each([
    [undefined, false],
    ["send-1", true],
  ])("reports ambiguous request failures as retryable only with idempotency", async (idempotencyKey, retryable) => {
    const { driver } = createResend(async () => { throw new Error("connection reset"); });
    await expect(driver.send({ ...message, idempotencyKey }, context)).resolves.toMatchObject([{ code: "NETWORK", retryable }, undefined]);
  });

  it("cancels and times out a stalled response body", async () => {
    useFakeTimers();
    const cancel = vi.fn();
    const { driver } = createResend(async () => new Response(new ReadableStream({ cancel })));

    const delivery = driver.send(message, context);
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(delivery).resolves.toMatchObject([{ code: "TIMEOUT", retryable: false }, undefined]);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("reports a batch request that gets no response in time as a timeout", async () => {
    useFakeTimers();
    const fetchFake = abortableFetch(() => new DOMException("aborted", "AbortError"));
    const { driver } = createResend(fetchFake);

    const plain = { ...message, attachments: undefined };
    const delivery = driver.sendBatch!([plain, plain], context);
    await vi.waitFor(() => expect(fetchFake).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(30_000);

    const result = await delivery;
    expect(result.created).toEqual([]);
    expect(result.errors).toMatchObject([{ error: { code: "TIMEOUT", retryable: false }, index: 0 }, { error: { code: "TIMEOUT", retryable: false }, index: 1 }]);
  });

  it("applies one deadline to the complete response body", async () => {
    useFakeTimers();
    const response = new Response(
      new ReadableStream({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 20_000));
          controller.enqueue(new Uint8Array([1]));
        },
      }),
    );
    const { driver } = createResend(async () => response);

    const delivery = driver.send(message, context);
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(delivery).resolves.toMatchObject([{ code: "TIMEOUT", retryable: false }, undefined]);
  });

  it.each(["rejecting", "pending"])(
    "does not wait for %s response cancellation",
    async (behavior) => {
      useFakeTimers();
      const cancel = vi.fn(() =>
        behavior === "rejecting"
          ? Promise.reject(new Error("cancel failed"))
          : new Promise<void>(() => {}),
      );
      const { driver } = createResend(async () => new Response(new ReadableStream({ cancel })));

      const delivery = driver.send(message, context);
      await vi.advanceTimersByTimeAsync(30_000);

      await expect(delivery).resolves.toMatchObject([{ code: "TIMEOUT", retryable: false }, undefined]);
      expect(cancel).toHaveBeenCalledOnce();
    },
  );

  it.each([
    [undefined, false],
    ["send-1", true],
  ])(
    "aborts a stalled request and reports idempotency-safe retryability",
    async (idempotencyKey, retryable) => {
      useFakeTimers();
      const { driver, request } = createResend(abortableFetch());

      const delivery = driver.send({ ...message, idempotencyKey }, context);
      await vi.advanceTimersByTimeAsync(30_000);

      await expect(delivery).resolves.toMatchObject([{ code: "TIMEOUT", retryable }, undefined]);
      expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    },
  );

  it("retries an ambiguous response timeout with idempotency", async () => {
    useFakeTimers();
    const { driver } = createResend(async () => new Response(new ReadableStream()));

    const delivery = driver.send({ ...message, idempotencyKey: "send-1" }, context);
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(delivery).resolves.toMatchObject([{ code: "TIMEOUT", retryable: true }, undefined]);
  });

  it("applies unsubscribe headers when called directly", async () => {
    const { driver, jsonBody } = createResend();
    await driver.send({ ...message, unsubscribe: { mailto: "leave@example.com", url: "https://example.com/unsubscribe" } }, context);
    expect(jsonBody().headers).toMatchObject({
      "List-Unsubscribe": "<https://example.com/unsubscribe>, <mailto:leave@example.com>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("accepts a lowercase one-click unsubscribe post value", async () => {
    const { driver, request } = createResend();
    await driver.send({
      ...message,
      headers: { "List-Unsubscribe": "<https://example.com/unsubscribe>", "List-Unsubscribe-Post": "list-unsubscribe=one-click" },
      unsubscribe: { url: "https://example.com/unsubscribe" },
    }, context);
    expect(request).toHaveBeenCalledOnce();
  });

  it("serializes the validated unsubscribe URL", async () => {
    const { driver, jsonBody } = createResend();
    await driver.send({ ...message, unsubscribe: { url: "https://example.com/un subscribe" } }, context);
    expect(jsonBody()).toMatchObject({ headers: { "List-Unsubscribe": "<https://example.com/un%20subscribe>" } });
  });

  it.each(["not address", "a>, <https://evil.test>", "leave\u0000@example.com"])(
    "rejects an invalid unsubscribe mailto target %j before dispatch",
    async (mailto) => {
      await expectResendRejected({ unsubscribe: { mailto } });
    },
  );

  it.each([
    ["one-click custom header omitting HTTPS target", { headers: { "List-Unsubscribe": "<mailto:leave@example.com>" }, unsubscribe: { url: "https://example.com/unsubscribe" } }],
    ["non-one-click custom header omitting configured target", { headers: { "List-Unsubscribe": "<mailto:other@example.com>" }, unsubscribe: { mailto: "leave@example.com", oneClick: false } }],
    ["one-click without URL", { unsubscribe: { mailto: "leave@example.com", oneClick: true } }],
  ] as const)("rejects invalid unsubscribe configuration (%s) before dispatch", async (_label, override) => {
    await expectResendRejected(override);
  });

  it.each(["", "List-Unsubscribe=No"])("rejects an invalid one-click unsubscribe post header %j before dispatch", async (post) => {
    await expectResendRejected({
      headers: { "List-Unsubscribe": "<https://example.com/unsubscribe>", "List-Unsubscribe-Post": post },
      unsubscribe: { url: "https://example.com/unsubscribe" },
    });
  });

  it.each(ambiguousOneClickMessages)("rejects ambiguous one-click headers before dispatch", async (options) => {
    await expectResendRejected(options);
  });

  it.each([
    ["explicit one-click", { oneClick: true, url: "   " }],
    ["explicit one-click", { oneClick: true, url: "not a URL" }],
    ["explicit one-click", { oneClick: true, url: "http://example.com/unsubscribe" }],
    ["implicit one-click", { url: "not a URL" }],
    ["implicit one-click", { url: "http://example.com/unsubscribe" }],
    ["non-one-click", { oneClick: false, url: "   " }],
    ["non-one-click", { oneClick: false, url: "not a URL" }],
  ] as const)("rejects an invalid %s unsubscribe URL %j before dispatch", async (_kind, unsubscribe) => {
    await expectResendRejected({ unsubscribe });
  });

  it("allows non-HTTPS unsubscribe URLs when one-click is disabled", async () => {
    const { driver, jsonBody } = createResend();
    await driver.send({ ...message, unsubscribe: { oneClick: false, url: "http://example.com/un subscribe" } }, context);
    expect(jsonBody()).toMatchObject({ headers: { "List-Unsubscribe": "<http://example.com/un%20subscribe>" } });
    expect(jsonBody().headers).not.toHaveProperty("List-Unsubscribe-Post");
  });

  it("cancels and rejects an oversized response body", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel, start(controller) { controller.enqueue(new Uint8Array(64 * 1024 + 1)); } }), { status: 200 });
    const { driver } = createResend(async () => response);
    await expect(driver.send(message, context)).resolves.toMatchObject([{ code: "PROVIDER", retryable: undefined }, undefined]);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("does not dispatch a pre-aborted send", async () => {
    const controller = new AbortController();
    controller.abort();
    await expectResendRejected({}, { code: "CANCELLED", driver: "resend", retryable: false }, { ...context, signal: controller.signal });
  });

  it("keeps caller cancellation connected through the response body", async () => {
    const controller = new AbortController();
    const { driver } = createResend(async () => new Response(new ReadableStream()));
    const delivery = driver.send(message, { ...context, signal: controller.signal });
    controller.abort();
    await expect(delivery).resolves.toMatchObject([{ code: "CANCELLED", driver: "resend", retryable: false }, undefined]);
  });

  it.each(["request", "response"] as const)("classifies a provider-shaped %s abort reason as cancellation", async (phase) => {
    const controller = new AbortController();
    const reason = emailProviderError("foreign", "NETWORK", "Prior delivery failed.", { retryable: true });
    const { driver } = createResend(async (_input, init) => {
      if (phase === "response") {
        queueMicrotask(() => controller.abort(reason));
        return new Response(new ReadableStream());
      }
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        queueMicrotask(() => controller.abort(reason));
      });
    });
    await expect(driver.send(message, { ...context, signal: controller.signal }))
      .resolves.toMatchObject([{ code: "CANCELLED", driver: "resend", retryable: false }, undefined]);
  });

  it.each([
    ["invalid idempotency header value", { idempotencyKey: "invalid\nvalue" }],
    ["empty primary recipient list", { to: [], cc: ["copy@example.com"] }],
    ["malformed message value", null],
  ] as const)("rejects %s before fetch", async (_label, input) => {
    await expectResendRejected(input);
  });

  it.each([
    { from: "" },
    { from: { email: "   " } },
    { to: "   " },
    { to: [{ email: "" }] },
    { cc: ["   "] },
    { bcc: [{ email: " " }] },
    { replyTo: "" },
  ])("rejects blank mailbox values before fetch", async (override) => {
    await expectResendRejected(override);
  });

  it.each(["", "   ", "x".repeat(257)])("rejects an out-of-range idempotency key before fetch", async (idempotencyKey) => {
    await expectResendRejected({ idempotencyKey });
  });

  it.each(["x", "x".repeat(256)])("accepts an idempotency key at the supported boundaries", async (idempotencyKey) => {
    const { driver, request } = createResend();
    await expect(driver.send({ ...message, idempotencyKey }, context)).resolves.toMatchObject([undefined, expect.anything()]);
    expect(request.mock.calls[0]![1]?.headers).toMatchObject({ "Idempotency-Key": idempotencyKey });
  });

  it.each(["", "soon", "-1h"])("rejects the delay %j without making a request", async (delay) => {
    await expectResendRejected({ delay: delay as "1h" });
  });

  it.each(["first\nsecond", "first\rsecond", "first\r\nsecond"])("canonicalizes body newlines before transfer encoding", async (text) => {
    const { EmailMessage, driver } = createCloudflare();
    await driver.send({ ...message, attachments: undefined, html: undefined, delay: undefined, text }, context);
    const raw = EmailMessage.mock.calls[0]?.[2];
    expect(raw).toEqual(expect.any(String));
    const encoded = String(raw).split("Content-Transfer-Encoding: base64\r\n\r\n")[1] ?? "";
    expect(Buffer.from(encoded.replaceAll("\r\n", ""), "base64").toString()).toBe("first\r\nsecond");
  });

  it("rejects delayed delivery before sending", async () => {
    await expectCloudflareRejected({ delay: "1h" }, { code: "UNSUPPORTED", driver: "cloudflare" }, { checkEmailMessage: true });
  });

  const unsupportedCloudflarePayloads = [
    ["delay", "delayed delivery"],
    ["idempotencyKey", "idempotency keys"],
  ] as const;

  it.each(unsupportedCloudflarePayloads)("rejects defined falsey %s values with the full diagnostic", async (key, description) => {
    const { EmailMessage, driver, send } = createCloudflare();
    for (const value of ["", false, 0, null]) {
      const input = Object.defineProperty({ ...message }, key, { value });
      await expect(driver.send(input, context)).resolves.toMatchObject([{
        code: "UNSUPPORTED",
        driver: "cloudflare",
        message: `Cloudflare Email does not support ${description}.`,
      }, undefined]);
    }
    expect(EmailMessage).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(unsupportedCloudflarePayloads)("reads options in order and stops at %s before later payloads", async (key, description) => {
    const reads: string[] = [];
    const input = { ...message };
    const { EmailMessage, driver, send } = createCloudflare();
    const selected = unsupportedCloudflarePayloads.findIndex(([option]) => option === key);
    for (const [index, [option]] of unsupportedCloudflarePayloads.entries()) {
      Object.defineProperty(input, option, {
        get() {
          reads.push(option);
          return index < selected ? undefined : "";
        },
      });
    }
    Object.defineProperty(input, "react", { get() { throw new Error("renderer must not be read"); } });

    await expect(driver.send(input, context)).resolves.toMatchObject([{
      code: "UNSUPPORTED",
      driver: "cloudflare",
      message: `Cloudflare Email does not support ${description}.`,
    }, undefined]);
    expect(reads).toEqual(unsupportedCloudflarePayloads.slice(0, selected + 1).map(([key]) => key));
    expect(EmailMessage).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(unsupportedCloudflarePayloads)("returns a provider error when %s throws", async (key) => {
    const cause = new Error("option getter failed");
    const input = Object.defineProperty({ ...message }, key, { get() { throw cause; } });
    const { driver, send } = createCloudflare();
    await expect(driver.send(input, context)).resolves.toMatchObject([{ cause, code: "PROVIDER", driver: "cloudflare", message: "Cloudflare Email send failed." }, undefined]);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    [true, "CANCELLED", "Cloudflare Email send was cancelled."],
    [false, "INVALID_OPTIONS", "Cloudflare Email owns the SuBjEcT header."],
  ] as const)("preserves earlier diagnostics with aborted=%s", async (aborted, code, diagnostic) => {
    const getter = vi.fn(() => { throw new Error("option must not be read"); });
    const input = Object.defineProperty({ ...message, headers: { SuBjEcT: "custom" } }, "delay", { get: getter });
    const { driver, send } = createCloudflare();
    await expect(driver.send(input, { ...context, signal: aborted ? AbortSignal.abort() : undefined }))
      .resolves.toMatchObject([{ code, driver: "cloudflare", message: diagnostic }, undefined]);
    expect(getter).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects an already-aborted send before Cloudflare delivery", async () => {
    const controller = new AbortController();
    controller.abort();
    await expectCloudflareRejected({}, { code: "CANCELLED", driver: "cloudflare", retryable: false }, { checkEmailMessage: true, sendContext: { ...context, signal: controller.signal } });
  });

  it("reports the Cloudflare delivery outcome after dispatch despite cancellation", async () => {
    const controller = new AbortController();
    let resolveSend: (() => void) | undefined;
    const send = vi.fn(() => new Promise<void>((resolve) => { resolveSend = resolve; }));
    const { driver } = createCloudflare({ send });

    const delivery = driver.send(message, { ...context, signal: controller.signal });
    expect(send).toHaveBeenCalledOnce();
    controller.abort();
    resolveSend?.();
    await expect(delivery).resolves.toMatchObject([undefined, { driver: "cloudflare" }]);
  });

  it.each<[string, Partial<EmailMessage>]>([
    ["idempotency keys", { idempotencyKey: "send-1" }],
    ["tags", { tags: [{ name: "kind", value: "welcome" }] }],
    ["metadata", { metadata: { campaign: "welcome" } }],
  ])("rejects unsupported %s before sending", async (_name, unsupported) => {
    await expectCloudflareRejected(unsupported, { code: "UNSUPPORTED", driver: "cloudflare" }, { checkEmailMessage: true });
  });

  it.each([
    { headers: { "X-Long": "x".repeat(1000) }, subject: "Welcome" },
    { headers: undefined, subject: "x".repeat(1000) },
  ])("rejects overlong raw headers", async ({ headers, subject }) => {
    await expectCloudflareRejected({ headers, delay: undefined, subject });
  });

  it("preserves a case-insensitive custom message ID", async () => {
    const { EmailMessage, driver } = createCloudflare();
    await expect(driver.send({ ...message, headers: { "message-id": "<stable@example.com>" } }, context))
      .resolves.toMatchObject([undefined, { id: "<stable@example.com>" }]);
    expect(EmailMessage.mock.calls[0]![2]).toContain("Message-ID: <stable@example.com>");
  });

  it.each([
    "  ",
    "not-a-msg-id",
    "<missing-domain@>",
    "<two@@example.com>",
    "<a..b@example.com>",
    "<a:b@example.com>",
    "<.leading@example.com>",
    "<trailing.@example.com>",
  ])("rejects malformed or empty custom message ID %j before delivery", async (id) => {
    await expectCloudflareRejected({ headers: { "message-id": id } }, undefined, { checkEmailMessage: true });
  });

  it("folds attachment base64 and escapes quoted filenames", async () => {
    const { EmailMessage, driver } = createCloudflare();
    await driver.send({ ...message, attachments: [{ content: new Uint8Array(120), filename: 'report\\"final.pdf' }] }, context);

    const raw = EmailMessage.mock.calls[0]![2] as string;
    expect(raw).toContain('filename="report\\\\\\"final.pdf"');
    const encoded = raw.match(/Content-Transfer-Encoding: base64\r\nContent-Disposition: [^\r]+\r\n\r\n([\s\S]+?)\r\n--vitehub-/)?.[1] ?? "";
    expect(encoded.split("\r\n").every((line) => line.length <= 76)).toBe(true);
    expect(encoded.replaceAll("\r\n", "")).toBe("A".repeat(160));
  });

  it.each([
    ["overlong attachment MIME header", { attachments: [{ content: "report", filename: `${"x".repeat(980)}.txt` }] }],
    ["header injection", { subject: "Hello\r\nBcc: attacker@example.com" }],
    ["NUL in subject", { subject: "Hello\0world" }],
    ["control char in header", { headers: { "X-Trace-Id": "trace\u0001id" } }],
    ["control char in display name", { from: { email: "hello@example.com", name: "Vite\u0007Hub" } }],
    ["DEL in attachment filename", { attachments: [{ content: "report", filename: "report\u007F.txt" }] }],
  ] as const)("rejects unsafe MIME header (%s) before sending", async (_label, invalid) => {
    await expectCloudflareRejected(invalid);
  });

  it.each(["Content-Type", "mime-version", "From", "Subject", "Date"])("rejects the transport-owned %s header", async (header) => {
    await expectCloudflareRejected({ headers: { [header]: "custom" } });
  });

  it.each(["Content-Type: text/plain", "bad header", "X-Test("])("rejects the invalid header name %s", async (header) => {
    await expectCloudflareRejected({ headers: { [header]: "value" } });
  });
});
