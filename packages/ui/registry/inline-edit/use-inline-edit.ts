import { computed, onScopeDispose, readonly, ref, toValue, watch } from "vue";
import type { InlineEditStatus, UseInlineEditOptions, UseInlineEditReturn } from "./types.ts";

const defaultAutosave = 500;

export function useInlineEdit(options: UseInlineEditOptions): UseInlineEditReturn {
  const base = ref(toValue(options.value));
  const draft = ref(base.value);
  const status = ref<InlineEditStatus>("idle");
  const error = ref<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | undefined;
  let again = false;

  const normalize = (value: string) => (toValue(options.trim) === false ? value : value.trim());
  const dirty = computed(() => normalize(draft.value) !== base.value);
  const autosave = () => {
    const value = toValue(options.autosave);
    return value === true ? defaultAutosave : value || 0;
  };

  watch(
    () => toValue(options.value),
    (value) => {
      if (value === base.value) return;
      const adopt = !dirty.value;
      base.value = value;
      if (adopt) draft.value = value;
    },
  );

  watch(draft, (_value, _previous, onCleanup) => {
    if (status.value === "invalid" || status.value === "error") {
      error.value = check(normalize(draft.value));
      status.value = error.value ? "invalid" : "idle";
    }
    const delay = autosave();
    if (!delay || !dirty.value || error.value) return;
    timer = setTimeout(() => void commit(), delay);
    onCleanup(() => clearTimeout(timer));
  });

  function check(value: string): string | undefined {
    return options.validate?.(value) || undefined;
  }

  function commit(): Promise<boolean> {
    clearTimeout(timer);
    if (running) {
      again = true;
      return running;
    }
    const next = normalize(draft.value);
    if (next === base.value) {
      if (draft.value !== next) draft.value = next;
      return Promise.resolve(true);
    }
    if (toValue(options.required) && !next) {
      draft.value = base.value;
      return Promise.resolve(false);
    }
    const invalid = check(next);
    if (invalid) {
      error.value = invalid;
      status.value = "invalid";
      return Promise.resolve(false);
    }
    running = save(next).finally(() => {
      running = undefined;
      if (!again) return;
      again = false;
      if (dirty.value && status.value === "saved") void commit();
    });
    return running;
  }

  async function save(next: string): Promise<boolean> {
    clearTimeout(settle);
    status.value = "saving";
    error.value = undefined;
    try {
      await options.save?.(next);
    } catch (failure) {
      status.value = "error";
      error.value =
        failure instanceof Error && failure.message
          ? failure.message
          : (toValue(options.errorLabel) ?? "Couldn't save");
      options.onError?.(failure);
      return false;
    }
    base.value = next;
    if (normalize(draft.value) === next) draft.value = next;
    status.value = "saved";
    options.onSaved?.(next);
    settle = setTimeout(() => {
      if (status.value === "saved") status.value = "idle";
    }, 2_000);
    return true;
  }

  function cancel(): void {
    clearTimeout(timer);
    draft.value = base.value;
    if (status.value === "invalid" || status.value === "error") {
      status.value = "idle";
      error.value = undefined;
    }
  }

  onScopeDispose(() => {
    clearTimeout(settle);
    if (dirty.value) void commit();
  });

  return {
    draft,
    value: readonly(base),
    status: readonly(status),
    error: readonly(error),
    dirty,
    commit,
    cancel,
  };
}
