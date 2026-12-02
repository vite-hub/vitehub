import type { ComponentPublicInstance } from "vue";

export function elementOf(value: Element | ComponentPublicInstance | null): HTMLElement | undefined {
  const element = value instanceof Element ? value : value?.$el;
  return element instanceof HTMLElement ? element : undefined;
}
