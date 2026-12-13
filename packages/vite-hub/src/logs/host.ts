import type { LogSource } from "./source.ts";

const sourceKey: unique symbol = Symbol.for("vitehub.logs.source");

type LogSourceScope = typeof globalThis & { [sourceKey]?: LogSource };

function logSourceScope(): LogSourceScope {
  // SAFETY: Only this module writes the Logs source slot of the global object.
  return globalThis as LogSourceScope;
}

/** The host connects a source. It remains the owner of capture and provider setup. */
export function installLogSource(projectRoot: string, source: LogSource): void {
  logSourceScope()[sourceKey] = source;
}

export function getLogSource(): LogSource | undefined {
  return logSourceScope()[sourceKey];
}
