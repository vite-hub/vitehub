import type { IconEnter, IconExit } from "@vite-hub/ui/motion";
import type { VNode } from "vue";

export type { IconEnter, IconExit };

/**
 * What the `#render` slot of a motion part gets. Bind `props` to your element, so the part finds it and keeps its
 * `data-slot`, and render `children` in it with `<component :is="children" />`.
 */
export interface MotionRenderProps {
  props: Record<string, unknown>;
  children: VNode;
}

export interface MorphTextProps {
  /** The text. A change morphs letter by letter, and the width follows. */
  text: string;
}

export interface MorphTextSlots {
  /** Renders your element in place of the `span`. */
  render?: (props: MotionRenderProps) => unknown;
}

export interface RollNumberProps {
  /** The number. A change rolls only the digits that change: up when it grows, down when it shrinks. */
  value: number;
  /** Formats `value`, such as with `Intl.NumberFormat`. */
  format?: (value: number) => string;
  /** The text to show in place of the formatted `value`, such as "$12.50" for 1250 cents. */
  text?: string;
}

export interface RollNumberSlots {
  /** Renders your element in place of the `span`. */
  render?: (props: MotionRenderProps) => unknown;
}

export interface SwapIconProps {
  /** The key of the icon. A change swaps the old icon for the new one. */
  name: string;
  /** How the old icon leaves: a blur, or toward a side, such as `right` for an arrow. */
  exit?: IconExit;
  /** How the new icon comes in. `draw` draws the stroke of a check or a spinner. */
  enter?: IconEnter;
  /** The icon turns, for a spinner. */
  spin?: boolean;
}

export interface SwapIconSlots {
  /** Draws the icon for `name`, such as a Lucide component. */
  default: (props: { name: string; spin: boolean }) => unknown;
}

export interface MotionListProps {
  /** The element that a new item grows from. Without it, the item grows in its own slot. */
  origin?: (item: HTMLElement) => Element | null | undefined;
  /** The element that a removed item leaves toward. Without it, the item folds away. */
  target?: () => Element | null | undefined;
}

export interface MotionListSlots {
  /** The keyed items. */
  default?: () => unknown;
  /** Renders your element, such as a `ul`, in place of the `div`. */
  render?: (props: MotionRenderProps) => unknown;
}
