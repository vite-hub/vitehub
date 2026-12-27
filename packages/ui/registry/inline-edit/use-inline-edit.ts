import { computed, type ComputedRef, type MaybeRefOrGetter, onScopeDispose, type Ref, shallowRef, toValue, watch } from "vue";
import { createInlineEditCore } from "./core.ts";
import type { InlineEditStatus } from "./types.ts";

export interface UseInlineEditOptions {
  value: MaybeRefOrGetter<string>;
  save?: (value: string) => unknown;
  validate?: (value: string) => string | false | null | undefined;
  autosave?: MaybeRefOrGetter<number | boolean | undefined>;
  trim?: MaybeRefOrGetter<boolean | undefined>;
  required?: MaybeRefOrGetter<boolean | undefined>;
  errorLabel?: MaybeRefOrGetter<string | undefined>;
  onSaved?: (value: string) => void;
  onError?: (error: unknown) => void;
}

export interface UseInlineEditReturn {
  draft: Ref<string>;
  value: Readonly<Ref<string>>;
  status: Readonly<Ref<InlineEditStatus>>;
  error: Readonly<Ref<string | undefined>>;
  dirty: ComputedRef<boolean>;
  commit: () => Promise<boolean>;
  cancel: () => void;
}

export function useInlineEdit(options: UseInlineEditOptions): UseInlineEditReturn {
  const { dispose, ...edit } = createInlineEdit(options);
  onScopeDispose(dispose);
  return edit;
}

export function createInlineEdit(options: UseInlineEditOptions, paused = () => false) {
  const core = createInlineEditCore({
    value: () => toValue(options.value),
    save: value => options.save?.(value),
    validate: value => options.validate?.(value),
    autosave: () => toValue(options.autosave),
    trim: () => toValue(options.trim),
    required: () => toValue(options.required),
    errorLabel: () => toValue(options.errorLabel),
    paused,
    onSaved: value => options.onSaved?.(value),
    onError: error => options.onError?.(error),
    onChange: () => (state.value = core.state()),
  });
  const state = shallowRef(core.state());
  watch(() => toValue(options.value), core.sync);
  watch(paused, core.schedule);

  return {
    draft: computed({ get: () => state.value.draft, set: core.setDraft }),
    value: computed(() => state.value.value),
    status: computed(() => state.value.status),
    error: computed(() => state.value.error),
    dirty: computed(() => (state.value, core.dirty())),
    commit: core.commit,
    cancel: core.cancel,
    dispose: core.dispose,
  };
}
