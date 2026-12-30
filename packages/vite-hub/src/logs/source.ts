import * as v from "valibot";

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts";

import type { Diagnostic } from "nostics";

export type LogLevel = "debug" | "info" | "warn" | "error";
export interface LogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  service: string;
  message: string;
  data: Record<string, unknown>;
}
export interface LogQuery {
  text?: string;
  level?: LogLevel;
  service?: string;
  cursor?: string;
  after?: string;
  limit?: number;
}
export interface LogPage {
  entries: LogEntry[];
  cursor?: string;
  dropped?: number;
}
export interface LogSourceInfo {
  id: string;
  label: string;
  retention:
    | { kind: "memory"; maxEntries: number; maxEntryBytes: number }
    | { kind: "external"; description: string };
  filters: ("text" | "level" | "service")[];
  supportsAfter?: boolean;
}

export const logLevelSchema: v.GenericSchema<unknown, LogLevel> = v.picklist([
  "debug",
  "info",
  "warn",
  "error",
]);
export const logTimestampSchema: v.GenericSchema<unknown, string> = v.pipe(v.string(), v.isoTimestamp());
export const logEntrySchema: v.GenericSchema<unknown, LogEntry> = v.object({
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
  timestamp: logTimestampSchema,
  level: logLevelSchema,
  service: v.string(),
  message: v.string(),
  data: v.record(v.string(), v.unknown()),
});
export const logQuerySchema: v.GenericSchema<unknown, LogQuery & { limit: number }> = v.object({
  text: v.optional(v.pipe(v.string(), v.maxLength(512))),
  level: v.optional(logLevelSchema),
  service: v.optional(v.pipe(v.string(), v.maxLength(512))),
  cursor: v.optional(v.pipe(v.string(), v.maxLength(1024))),
  after: v.optional(v.pipe(v.string(), v.maxLength(1024))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500)), 200),
});
export const logSourceInfoSchema: v.GenericSchema<unknown, LogSourceInfo> = v.object({
  id: v.string(),
  label: v.string(),
  retention: v.variant("kind", [
    v.object({ kind: v.literal("memory"), maxEntries: v.number(), maxEntryBytes: v.number() }),
    v.object({ kind: v.literal("external"), description: v.string() }),
  ]),
  filters: v.array(v.picklist(["text", "level", "service"])),
  supportsAfter: v.optional(v.boolean()),
});
export const logPageSchema: v.GenericSchema<unknown, LogPage> = v.object({
  entries: v.array(logEntrySchema),
  cursor: v.optional(v.string()),
  dropped: v.optional(v.number()),
});
/** Reads an existing pipeline. This contract never initializes a logger or exporter. */
export interface LogSource {
  readonly info: LogSourceInfo;
  query(query: LogQuery, options?: { signal?: AbortSignal }): Promise<LogPage>;
}

/** The error that a `LogSource` throws when a cursor points to events it no longer keeps: `LOGS_CURSOR_EXPIRED`. */
export function logCursorExpiredError(): Diagnostic {
  return viteHubErrorDiagnostics.LOGS_CURSOR_EXPIRED();
}

/** Whether a `LogSource` rejected the cursor of the query as expired. */
export function isLogCursorExpiredError(error: unknown): boolean {
  return error instanceof Error && Reflect.get(error, "code") === "LOGS_CURSOR_EXPIRED";
}

/** Validate once at the transport boundary. Adapters must reject filters they cannot apply. */
export function parseLogQuery(input: unknown): v.InferOutput<typeof logQuerySchema> {
  return v.parse(logQuerySchema, input);
}
