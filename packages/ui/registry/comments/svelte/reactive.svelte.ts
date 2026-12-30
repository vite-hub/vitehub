import { createCommentTask } from "@vite-hub/ui/comments/core";
import { untrack } from "svelte";

export function onChange(read: () => unknown, run: () => void): void {
  let first = true;
  $effect(() => {
    read();
    if (first) {
      first = false;
      return;
    }
    untrack(run);
  });
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (!sameValue(left[index], right[index])) return false;
    }
    return true;
  }
  if (Array.isArray(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key) || !sameValue(Reflect.get(left, key), Reflect.get(right, key))) return false;
  }
  return true;
}

export function stable<Value>(read: () => Value): () => Value {
  let hasPrevious = false;
  let previous: Value;
  const value = $derived.by(() => {
    const next = read();
    if (hasPrevious && sameValue(previous, next)) return previous;
    hasPrevious = true;
    previous = next;
    return next;
  });
  return () => value;
}

export function createTask() {
  const view = $state<{ busy: boolean; error: string | undefined }>({ busy: false, error: undefined });
  return { view, run: createCommentTask(view) };
}
