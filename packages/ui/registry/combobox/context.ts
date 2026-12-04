import { inject } from "vue";
import type { InjectionKey } from "vue";

export interface ComboboxContext {
  multiple: () => boolean;
}

export const comboboxKey: InjectionKey<ComboboxContext> = Symbol("vitehub-combobox");

export function useComboboxContext(): ComboboxContext {
  return inject(comboboxKey, { multiple: () => false });
}
