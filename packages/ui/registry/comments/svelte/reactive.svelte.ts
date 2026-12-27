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

export function stable<Value>(read: () => Value): () => Value {
  const raw = $derived(read());
  const key = $derived(JSON.stringify(raw));
  const value = $derived.by(() => {
    void key;
    return untrack(() => raw);
  });
  return () => value;
}

export function createTask() {
  const view = $state<{ busy: boolean; error: string | undefined }>({ busy: false, error: undefined });
  return { view, run: createCommentTask(view) };
}
