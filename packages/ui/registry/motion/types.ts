import type { IconEnter, IconExit } from "@vite-hub/ui/motion";
import type { VNode } from "vue";

export type { IconEnter, IconExit };

export interface MotionRenderProps {
  props: Record<string, unknown>;
  children: VNode;
}

export interface MorphTextProps {
  text: string;
}

export interface MorphTextSlots {
  render?: (props: MotionRenderProps) => unknown;
}

export interface RollNumberProps {
  value: number;
  format?: (value: number) => string;
  text?: string;
}

export interface RollNumberSlots {
  render?: (props: MotionRenderProps) => unknown;
}

export interface SwapIconProps {
  name: string;
  exit?: IconExit;
  enter?: IconEnter;
  spin?: boolean;
}

export interface SwapIconSlots {
  default: (props: { name: string; spin: boolean }) => unknown;
}

export interface MotionListProps {
  origin?: (item: HTMLElement) => Element | null | undefined;
  target?: () => Element | null | undefined;
}

export interface MotionListSlots {
  default?: () => unknown;
  render?: (props: MotionRenderProps) => unknown;
}
