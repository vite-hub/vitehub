export function sameShallow(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null)
    return false;
  const keys = Reflect.ownKeys(left);
  return (
    keys.length === Reflect.ownKeys(right).length &&
    keys.every((key) => Object.is(Reflect.get(left, key), Reflect.get(right, key)))
  );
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
  if (!isPlain(left) || !isPlain(right) || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameContent(Reflect.get(left, key), Reflect.get(right, key)))
  );
}

/**
 * Returns a function that copies plain objects and arrays at any depth and puts a function that never changes in
 * the place of each function that `accepts` allows, by default all. That function calls the one at the same place
 * in the value copied last.
 */
export function createLatestFunctions(accepts: (key: string) => boolean = () => true): <T>(value: T) => T {
  let latest: unknown;
  const kept = new Map<string, (...values: unknown[]) => unknown>();
  const copy = (value: unknown, path: string[]): unknown => {
    if (typeof value === "function" && accepts(path.at(-1) ?? "")) {
      const id = JSON.stringify(path);
      if (!kept.has(id))
        kept.set(id, (...values) => {
          const current = path.reduce<unknown>((owner, key) => (isPlain(owner) ? Reflect.get(owner, key) : undefined), latest);
          if (typeof current !== "function") return undefined;
          const result: unknown = Reflect.apply(current, undefined, values);
          return result;
        });
      return kept.get(id);
    }
    if (Array.isArray(value)) return value.map((item, index) => copy(item, [...path, String(index)]));
    if (!isPlain(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item, [...path, key])]));
  };
  return <T>(value: T) => {
    latest = value;
    // SAFETY: The copy has the shape of the value: each object, array and function is replaced by one of its kind.
    return copy(value, []) as T;
  };
}
