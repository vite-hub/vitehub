import { computed, onScopeDispose, readonly, ref, toValue, watch } from "vue";
import type { InlineEditStatus, UseInlineEditOptions, UseInlineEditReturn } from "./types.ts";

const defaultAutosave = 500;

export function useInlineEdit(options: UseInlineEditOptions): UseInlineEditReturn {
  const { dispose, ...edit } = createInlineEdit(options);
  onScopeDispose(dispose);
  return edit;
}

export function createInlineEdit(options: UseInlineEditOptions, paused = () => false) {
  const base = ref(toValue(options.value));
  const draft = ref(base.value);
  const status = ref<InlineEditStatus>("idle");
  const error = ref<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | undefined;
  let queued: Promise<boolean> | undefined;
  let disposed = false;
  const inFlight = ref<string>();
  const cancelled = ref(false);

  const normalize = (value: string) => (toValue(options.trim) === false ? value : value.trim());
  const dirty = computed(
    () => !cancelled.value && normalize(draft.value) !== normalize(inFlight.value ?? base.value),
  );
  const autosave = () => {
    const value = toValue(options.autosave);
    return value === true ? defaultAutosave : value || 0;
  };

  watch(
    () => toValue(options.value),
    (value) => {
      if (value === base.value) return;
      const adopt = inFlight.value === undefined && !dirty.value;
      base.value = value;
      if (adopt) draft.value = value;
    },
  );

  watch(
    draft,
    () => {
      cancelled.value = false;
      if (status.value === "invalid" || status.value === "error") {
        error.value = check(normalize(draft.value));
        status.value = error.value ? "invalid" : "idle";
      }
    },
    { flush: "sync" },
  );

  watch([draft, paused], (_, __, onCleanup) => {
    const delay = autosave();
    if (paused() || !delay || !dirty.value || error.value) return;
    timer = setTimeout(() => void commit(), delay);
    onCleanup(() => clearTimeout(timer));
  });

  function check(value: string): string | undefined {
    return options.validate?.(value) || undefined;
  }

  function commit(): Promise<boolean> {
    clearTimeout(timer);
    if (paused()) return Promise.resolve(false);
    if (running) {
      if (queued) return queued;
      if (!dirty.value) return running;
      queued = running.then(() => {
        queued = undefined;
        return commit();
      });
      return queued;
    }
    const next = normalize(draft.value);
    if (!dirty.value) {
      draft.value = base.value;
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
    return save(next);
  }

  function save(next: string): Promise<boolean> {
    const pending = Promise.withResolvers<boolean>();
    running = pending.promise;
    inFlight.value = next;
    clearTimeout(settle);
    status.value = "saving";
    error.value = undefined;

    function finish(ok: boolean) {
      running = undefined;
      inFlight.value = undefined;
      cancelled.value = false;
      pending.resolve(ok);
    }

    function succeed() {
      base.value = next;
      if (cancelled.value || normalize(draft.value) === next) draft.value = next;
      status.value = "saved";
      try {
        options.onSaved?.(next);
      } finally {
        finish(true);
      }
      if (!disposed) {
        settle = setTimeout(() => {
          if (status.value === "saved") status.value = "idle";
        }, 2_000);
      }
    }

    function fail(failure: unknown) {
      status.value = "error";
      error.value =
        failure !== null &&
        typeof failure === "object" &&
        "message" in failure &&
        typeof failure.message === "string" &&
        failure.message
          ? failure.message
          : (toValue(options.errorLabel) ?? "Couldn't save");
      try {
        options.onError?.(failure);
      } finally {
        finish(false);
      }
    }

    try {
      const result = options.save?.(next);
      if (
        result !== null &&
        (typeof result === "object" || typeof result === "function") &&
        "then" in result &&
        typeof result.then === "function"
      ) {
        void Promise.resolve(result).then(succeed, fail);
        return pending.promise;
      }
    } catch (failure) {
      fail(failure);
      return pending.promise;
    }
    succeed();
    return pending.promise;
  }

  function cancel(): void {
    clearTimeout(timer);
    draft.value = base.value;
    cancelled.value = inFlight.value !== undefined;
    if (status.value === "invalid" || status.value === "error") {
      status.value = "idle";
      error.value = undefined;
    }
  }

  function dispose() {
    disposed = true;
    clearTimeout(timer);
    clearTimeout(settle);
    if (dirty.value) void commit();
  }

  return {
    draft,
    value: readonly(base),
    status: readonly(status),
    error: readonly(error),
    dirty,
    commit,
    cancel,
    dispose,
  };
}
