function serializeBounded(value: unknown, limit: number, seen: Set<object>): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return JSON.stringify(value.length > limit ? value.slice(0, limit) : value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "bigint") return JSON.stringify(`${value}n`);
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return '"[Circular]"';
  if ("toJSON" in value && typeof value.toJSON === "function") {
    return serializeBounded(value.toJSON(), limit, seen);
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      let out = "[";
      for (let index = 0; index < value.length && out.length < limit; index++) {
        if (index > 0) out += ", ";
        const item = value[index];
        out += item === undefined || typeof item === "function" || typeof item === "symbol"
          ? "null"
          : serializeBounded(item, limit - out.length, seen);
      }
      return `${out}${out.length >= limit ? "…" : "]"}`;
    }
    let out = "{";
    let count = 0;
    for (const key of Object.keys(value)) {
      const item: unknown = Reflect.get(value, key);
      if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
      if (count++ > 0) out += ", ";
      out += `${JSON.stringify(key)}: ${serializeBounded(item, limit - out.length, seen)}`;
      if (out.length >= limit) break;
    }
    return `${out}${out.length >= limit ? "…" : "}"}`;
  }
  finally {
    seen.delete(value);
  }
}

export function fastPayloadPreview(value: unknown, limit = 112): string {
  let source: string;
  if (typeof value === "string") {
    source = value;
  }
  else {
    try {
      source = serializeBounded(value, limit + 16, new Set()).replaceAll(/\s+/g, " ");
    }
    catch (error) {
      source = error instanceof Error ? `[Unable to display payload: ${error.message}]` : "[Unable to display payload]";
    }
  }
  const compact = source.trim();
  return compact.length > limit ? `${compact.slice(0, limit - 1)}…` : compact || "Empty payload";
}
