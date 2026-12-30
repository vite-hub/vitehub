import { getCurrentScope, type MaybeRefOrGetter, onScopeDispose, readonly, ref, type Ref, toValue } from "vue";
import { type CopyValue, createCopy } from "./core.ts";

export type { CopyValue };

export interface UseCopyOptions {
  duration?: MaybeRefOrGetter<number | undefined>;
}

export interface UseCopyReturn {
  copy: (value: CopyValue) => Promise<boolean>;
  copied: Readonly<Ref<boolean>>;
  failed: Readonly<Ref<boolean>>;
}

export function useCopy(options: UseCopyOptions = {}): UseCopyReturn {
  const copied = ref(false);
  const failed = ref(false);
  const { copy, stop } = createCopy(() => toValue(options.duration), (state) => {
    copied.value = state.copied;
    failed.value = state.failed;
  });
  if (getCurrentScope()) onScopeDispose(stop);

  return { copy, copied: readonly(copied), failed: readonly(failed) };
}
