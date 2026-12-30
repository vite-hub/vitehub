import type { InlineEditStatus } from "./types.ts";

const defaultAutosave = 500;

export interface InlineEditCoreOptions {
  value: () => string;
  save?: (value: string) => unknown;
  validate?: (value: string) => string | false | null | undefined;
  autosave?: () => number | boolean | undefined;
  trim?: () => boolean | undefined;
  required?: () => boolean | undefined;
  errorLabel?: () => string | undefined;
  paused?: () => boolean;
  onSaved?: (value: string) => void;
  onError?: (error: unknown) => void;
  onChange?: () => void;
}

export interface InlineEditState {
  draft: string;
  value: string;
  status: InlineEditStatus;
  error: string | undefined;
  dirty: boolean;
}

export function createInlineEditCore(options: InlineEditCoreOptions) {
  let base = options.value();
  let draft = base;
  let status: InlineEditStatus = "idle";
  let error: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | undefined;
  let queued: Promise<boolean> | undefined;
  let disposed = false;
  let scheduled = false;
  let inFlight: string | undefined;
  let cancelled = false;

  const paused = () => options.paused?.() ?? false;
  const normalize = (value: string) => (options.trim?.() === false ? value : value.trim());
  const dirty = () => !cancelled && normalize(draft) !== normalize(inFlight ?? base);
  const changed = () => options.onChange?.();
  const check = (value: string) => options.validate?.(value) || undefined;

  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      clearTimeout(timer);
      const autosave = options.autosave?.();
      const delay = autosave === true ? defaultAutosave : autosave || 0;
      if (disposed || paused() || !delay || !dirty() || error) return;
      timer = setTimeout(() => void commit(), delay);
    });
  }

  function write(value: string): void {
    if (value === draft) return;
    draft = value;
    cancelled = false;
    if (status === "invalid" || status === "error") {
      error = check(normalize(draft));
      status = error ? "invalid" : "idle";
    }
    schedule();
  }

  function commit(): Promise<boolean> {
    clearTimeout(timer);
    if (paused()) return Promise.resolve(false);
    if (running) {
      if (queued) return queued;
      if (!dirty()) return running;
      queued = running.then(() => {
        queued = undefined;
        return commit();
      });
      return queued;
    }
    const next = normalize(draft);
    if (!dirty()) {
      write(base);
      changed();
      return Promise.resolve(true);
    }
    if (options.required?.() && !next) {
      write(base);
      changed();
      return Promise.resolve(false);
    }
    const invalid = check(next);
    if (invalid) {
      error = invalid;
      status = "invalid";
      changed();
      return Promise.resolve(false);
    }
    return save(next);
  }

  function save(next: string): Promise<boolean> {
    const pending = Promise.withResolvers<boolean>();
    running = pending.promise;
    inFlight = next;
    clearTimeout(settle);
    status = "saving";
    error = undefined;
    changed();

    function finish(ok: boolean) {
      running = undefined;
      inFlight = undefined;
      cancelled = false;
      changed();
      pending.resolve(ok);
    }

    function succeed() {
      base = next;
      if (cancelled || normalize(draft) === next) write(next);
      status = "saved";
      changed();
      try {
        options.onSaved?.(next);
      }
      finally {
        finish(true);
      }
      if (!disposed) {
        settle = setTimeout(() => {
          if (status !== "saved") return;
          status = "idle";
          changed();
        }, 2_000);
      }
    }

    function fail(failure: unknown) {
      status = "error";
      error = failure !== null && typeof failure === "object" && "message" in failure && typeof failure.message === "string" && failure.message
        ? failure.message
        : (options.errorLabel?.() ?? "Couldn't save");
      changed();
      try {
        options.onError?.(failure);
      }
      finally {
        finish(false);
      }
    }

    try {
      const result = options.save?.(next);
      if (result !== null && (typeof result === "object" || typeof result === "function") && "then" in result && typeof result.then === "function") {
        void Promise.resolve(result).then(succeed, fail);
        return pending.promise;
      }
    }
    catch (failure) {
      fail(failure);
      return pending.promise;
    }
    succeed();
    return pending.promise;
  }

  return {
    state: (): InlineEditState => ({ draft, value: base, status, error, dirty: dirty() }),
    dirty,
    setDraft(value: string): void {
      write(value);
      changed();
    },
    sync(): void {
      const value = options.value();
      if (value === base) return;
      const adopt = inFlight === undefined && !dirty();
      base = value;
      if (adopt) write(value);
      changed();
    },
    schedule,
    commit,
    cancel(): void {
      clearTimeout(timer);
      write(base);
      cancelled = inFlight !== undefined;
      if (status === "invalid" || status === "error") {
        status = "idle";
        error = undefined;
      }
      changed();
    },
    resume(): void {
      disposed = false;
    },
    dispose(): void {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(settle);
      if (dirty()) void commit();
    },
  };
}
