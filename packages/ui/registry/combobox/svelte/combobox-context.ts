import { getContext, setContext } from "svelte";

const key = Symbol("vitehub-combobox");

export function provideMultiple(multiple: () => boolean): void {
  setContext(key, multiple);
}

export function useMultiple(): () => boolean {
  return getContext<(() => boolean) | undefined>(key) ?? (() => false);
}
