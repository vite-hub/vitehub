import type { VNode } from "vue";

/** `ghost` is a plain line of text. `outline` adds a border below, for a row boundary. */
export type MarkerVariant = "ghost" | "outline";

export interface MarkerProps {
  variant?: MarkerVariant;
}

export interface MarkerSlots {
  /** The parts: `MarkerIcon` and `MarkerContent`. */
  default?: () => unknown;
  /**
   * Renders your element, such as a link, in place of the `div`. Bind `props` to it and render `children` in it with
   * `<component :is="children" />`.
   */
  render?: (props: { props: Record<string, unknown>; children: VNode }) => unknown;
}

export interface MarkerSeparatorSlots {
  /** The parts between the two lines: `MarkerIcon` and `MarkerContent`. */
  default?: () => unknown;
}

export interface MarkerIconSlots {
  /** The icon, such as a Lucide component. */
  default?: () => unknown;
}

export interface MarkerContentSlots {
  /** The text. A link in it is underlined. */
  default?: () => unknown;
}
