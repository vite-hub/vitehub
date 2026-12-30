import { isRecord } from "@vite-hub/internal/object";

export function sameShallow(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!Object.is(left[i], right[i])) return false;
    }
    return true;
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  let count = 0;
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    count++;
    if (!Object.hasOwn(right, key)) return false;
    if (!Object.is(left[key], right[key])) return false;
  }
  for (const key in right) {
    if (Object.hasOwn(right, key)) count--;
  }
  return count === 0;
}

export function copyShallow<T>(value: T): T {
  // SAFETY: T is an array type here, and the copy holds the same items in the same order.
  if (Array.isArray(value)) return [...value] as T;
  return typeof value === "object" && value !== null ? { ...value } : value;
}

function isPlain(value: unknown): value is Record<string, unknown> | unknown[] {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return true;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** True when two values hold the same content. Plain objects and arrays compare by content at any depth, everything else by identity. */
export function sameContent(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!isPlain(left) || !isPlain(right)) return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!sameContent(left[i], right[i])) return false;
    }
    return true;
  }
  if (Array.isArray(right)) return false;
  let count = 0;
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    count++;
    if (!Object.hasOwn(right, key)) return false;
    if (!sameContent(left[key], right[key])) return false;
  }
  for (const key in right) {
    if (Object.hasOwn(right, key)) count--;
  }
  return count === 0;
}

/**
 * Returns a function that copies plain objects and arrays at any depth and puts a function that never changes in
 * the place of each function that `accepts` allows, by default all. That function calls the one at the same place
 * in the value copied last.
 */
export function createLatestFunctions(accepts: (key: string) => boolean = () => true): <T>(value: T) => T {
  let latest: unknown;
  let hasLast = false;
  let lastOutput: unknown;
  const kept = new Map<string, (...values: unknown[]) => unknown>();

  const matches = (value: unknown, out: unknown, key: string): boolean => {
    if (typeof value === "function" && accepts(key)) return typeof out === "function";
    if (Object.is(value, out)) return true;
    if (!isPlain(value) || !isPlain(out)) return false;
    if (Array.isArray(value)) {
      if (!Array.isArray(out) || value.length !== out.length) return false;
      for (let i = 0; i < value.length; i++) {
        if (!matches(value[i], out[i], String(i))) return false;
      }
      return true;
    }
    if (Array.isArray(out)) return false;
    let count = 0;
    for (const k in value) {
      if (!Object.hasOwn(value, k)) continue;
      count++;
      if (!Object.hasOwn(out, k)) return false;
      if (!matches(value[k], out[k], k)) return false;
    }
    for (const k in out) {
      if (Object.hasOwn(out, k)) count--;
    }
    return count === 0;
  };

  const copy = (value: unknown, keyPath: string, keys: string[], lastKey: string): unknown => {
    if (typeof value === "function" && accepts(lastKey)) {
      let wrapped = kept.get(keyPath);
      if (!wrapped) {
        const path = keys.slice();
        wrapped = (...values) => {
          let owner: unknown = latest;
          for (let i = 0; i < path.length; i++) {
            if (!isPlain(owner)) return undefined;
            owner = Reflect.get(owner, path[i]!);
          }
          if (typeof owner !== "function") return undefined;
          const result: unknown = Reflect.apply(owner, undefined, values);
          return result;
        };
        kept.set(keyPath, wrapped);
      }
      return wrapped;
    }
    if (!isPlain(value)) return value;
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      for (let i = 0; i < value.length; i++) {
        const k = String(i);
        keys.push(k);
        result.push(copy(value[i], `${keyPath}${k.length}:${k}`, keys, k));
        keys.pop();
      }
      return result;
    }
    const result: Record<string, unknown> = {};
    for (const k in value) {
      if (!Object.hasOwn(value, k)) continue;
      keys.push(k);
      result[k] = copy(value[k], `${keyPath}${k.length}:${k}`, keys, k);
      keys.pop();
    }
    return result;
  };

  return <T>(value: T) => {
    latest = value;
    if (hasLast && matches(value, lastOutput, "")) {
      // SAFETY: lastOutput has the shape of value with accepted functions replaced by stable wrappers.
      return lastOutput as T;
    }
    const output = copy(value, "", [], "");
    hasLast = true;
    lastOutput = output;
    // SAFETY: The copy has the shape of the value: each object, array and function is replaced by one of its kind.
    return output as T;
  };
}
