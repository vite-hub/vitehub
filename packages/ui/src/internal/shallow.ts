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
  if (Array.isArray(value)) return [...value] as T;
  return typeof value === "object" && value !== null ? { ...value } : value;
}

function isPlain(value: unknown): value is Record<string, unknown> | unknown[] {
  if (typeof value !== "object" || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return Array.isArray(value) || proto === Object.prototype || proto === null;
}

/** True when two values hold the same content. Plain objects and arrays compare by content at any depth, everything else by identity. */
export function sameContent(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!isPlain(left) || !isPlain(right) || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => key in right && sameContent(Reflect.get(left, key), Reflect.get(right, key)))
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
          return typeof current === "function" ? (current(...values) as unknown) : undefined;
        });
      return kept.get(id);
    }
    if (Array.isArray(value)) return value.map((item, index) => copy(item, [...path, String(index)]));
    if (!isPlain(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item, [...path, key])]));
  };
  return <T>(value: T) => {
    latest = value;
    return copy(value, []) as T;
  };
}
