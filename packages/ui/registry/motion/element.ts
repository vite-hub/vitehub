import type { ComponentPublicInstance } from "vue";

/**
 * The element of a function ref. The `#render` slot can bind the part's props to an element or to a component, and a
 * component gives its root element.
 */
export function elementOf(value: Element | ComponentPublicInstance | null): HTMLElement | undefined {
  const element = value instanceof Element ? value : value?.$el;
  return element instanceof HTMLElement ? element : undefined;
}
