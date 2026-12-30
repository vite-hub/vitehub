import { createLogger, initLogger } from "evlog";
import { Diagnostic } from "nostics";
import { describe, expect, it } from "vitest";
import { createLogBuffer } from "../src/logs/memory.ts";

const entry = (id: string) => ({
  id,
  timestamp: "2026-10-28T12:00:00.000Z",
  level: "info" as const,
  service: "app",
  message: "Request completed",
  data: { request: id },
});

describe("Logs source", () => {
  it("drops invalid drain timestamps before reading the page", async () => {
    const buffer = createLogBuffer();
    buffer.append(entry("a"));
    buffer.drain({ event: { ...entry("b"), environment: "test", timestamp: "2026-13-31T12:00:00Z" } });
    expect(await buffer.source.query({})).toEqual({ entries: [entry("a")], dropped: 1 });
  });
  it.each([["trace", "debug"], ["fatal", "error"]] as const)("maps Evlog %s to the Console %s level without losing the event", async (level, expected) => {
    const buffer = createLogBuffer();
    const event = { timestamp: entry("a").timestamp, service: "app", environment: "test", level, message: "Event" };
    buffer.drain({ event });
    const page = await buffer.source.query({ level: expected });
    expect(page.entries).toHaveLength(1);
    expect(page.entries[0]?.level).toBe(expected);
    expect(page.entries[0]?.data.level).toBe(level);
  });
  it("reuses Evlog emission and redaction while retaining Nostics guidance", async () => {
    const buffer = createLogBuffer();
    initLogger({
      silent: true,
      redact: { paths: ["password"] },
      drain: buffer.drain,
      env: { service: "logs-test" },
    });
    const logger = createLogger();
    const diagnostic = new Diagnostic({
      code: "TEST_FAILED",
      why: "Provider unavailable",
      fix: "Retry",
      docs: "https://example.com/help",
      sources: ["server/api.ts:1:1"],
      data: { attempt: 1 },
    });
    logger.set({ password: "private-value", diagnostic: diagnostic.toJSON() });
    logger.emit();
    const page = await buffer.source.query({});
    expect(page.entries).toHaveLength(1);
    expect(page.entries[0]?.data.password).not.toBe("private-value");
    expect(page.entries[0]?.data.diagnostic).toMatchObject({
      name: "TEST_FAILED",
      why: "Provider unavailable",
      fix: "Retry",
      data: { attempt: 1 },
      sources: ["server/api.ts:1:1"],
    });
  });
  it("reads newest first with stable pagination while new events arrive", async () => {
    const buffer = createLogBuffer();
    for (const id of ["a", "b", "c"]) buffer.append(entry(id));
    const first = await buffer.source.query({ limit: 2 });
    expect(first.entries.map((event) => event.id)).toEqual(["c", "b"]);
    buffer.append(entry("d"));
    expect(
      (await buffer.source.query({ cursor: first.cursor })).entries.map((event) => event.id),
    ).toEqual(["a"]);
  });
  it("bounds retention, rejects expired cursors and deduplicates replay", async () => {
    const buffer = createLogBuffer({ maxEntries: 2 });
    buffer.append(entry("a"));
    buffer.append(entry("a"));
    buffer.append(entry("b"));
    expect((await buffer.source.query({})).entries).toHaveLength(2);
    buffer.append(entry("c"));
    expect((await buffer.source.query({})).dropped).toBe(1);
    await expect(buffer.source.query({ cursor: "a" })).rejects.toMatchObject({
      code: "LOGS_CURSOR_EXPIRED",
    });
  });
  it("accepts a replay once the previous entry is evicted or cleared", async () => {
    const buffer = createLogBuffer({ maxEntries: 2 });
    for (const id of ["a", "b", "c", "a", "a"]) buffer.append(entry(id));
    const page = await buffer.source.query({});
    expect(page.entries.map((event) => event.id)).toEqual(["a", "c"]);
    expect(page.dropped).toBe(2);

    buffer.clear();
    buffer.append(entry("c"));
    expect(await buffer.source.query({})).toMatchObject({ entries: [entry("c")], dropped: 0 });
  });
  it("snapshots structured fields and keeps query callers from mutating stored events", async () => {
    const buffer = createLogBuffer();
    const event = entry("a");
    buffer.append(event);
    event.data.request = "changed";
    const page = await buffer.source.query({});
    page.entries[0]!.data.request = "also changed";
    expect((await buffer.source.query({})).entries[0]?.data.request).toBe("a");
  });
  it("filters structured diagnostic fields, severity and service", async () => {
    const buffer = createLogBuffer();
    buffer.append({
      ...entry("a"),
      level: "error",
      data: {
        diagnostic: {
          code: "DEMO_R001",
          why: "Denied",
          fix: "Grant access",
          data: { source: "notes" },
        },
      },
    });
    buffer.append(entry("b"));
    expect(
      (await buffer.source.query({ text: "DEMO_R001", level: "error", service: "app" })).entries,
    ).toHaveLength(1);
    expect((await buffer.source.query({ service: "another" })).entries).toEqual([]);
  });
  it("drops oversized entries without disrupting the producer and supports abort", async () => {
    const buffer = createLogBuffer({ maxEntryBytes: 256 });
    expect(() => buffer.append({ ...entry("a"), message: "x".repeat(500) })).not.toThrow();
    expect(await buffer.source.query({})).toMatchObject({ entries: [], dropped: 1 });
    await expect(buffer.source.query({}, { signal: AbortSignal.abort() })).rejects.toBeDefined();
    await expect(buffer.source.query({ limit: 501 })).rejects.toBeDefined();
  });
  it("preserves ordering, cursor pagination, and after queries across ring wrap-around", async () => {
    const buffer = createLogBuffer({ maxEntries: 4 });
    for (let index = 1; index <= 11; index++) buffer.append(entry(`e${index}`));
    const first = await buffer.source.query({ limit: 2 });
    expect(first.entries.map((event) => event.id)).toEqual(["e11", "e10"]);
    expect(first.cursor).toBe("e10");
    expect(first.dropped).toBe(7);

    const second = await buffer.source.query({ cursor: first.cursor, limit: 2 });
    expect(second.entries.map((event) => event.id)).toEqual(["e9", "e8"]);
    expect(second.cursor).toBeUndefined();

    const newer = await buffer.source.query({ after: "e9" });
    expect(newer.entries.map((event) => event.id)).toEqual(["e11", "e10"]);

    const empty = await buffer.source.query({ after: "e11" });
    expect(empty.entries).toEqual([]);

    await expect(buffer.source.query({ after: "e7" })).rejects.toMatchObject({
      code: "LOGS_CURSOR_EXPIRED",
    });
    await expect(buffer.source.query({ cursor: "e7" })).rejects.toMatchObject({
      code: "LOGS_CURSOR_EXPIRED",
    });
  });
});
