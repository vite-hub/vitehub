import type { IconEnter, IconExit } from "../../src/motion/helpers/icon.ts";

export type { IconEnter, IconExit };

export interface MotionRenderProps<Children = unknown> {
  props: Record<string, unknown>;
  children: Children;
}

export interface MorphTextProps {
  text: string;
}

export interface MorphTextSlots<Children = unknown> {
  render?: (props: MotionRenderProps<Children>) => unknown;
}

export interface RollNumberProps {
  value: number;
  format?: (value: number) => string;
  text?: string;
}

export interface RollNumberSlots<Children = unknown> {
  render?: (props: MotionRenderProps<Children>) => unknown;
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

export interface MotionListSlots<Children = unknown> {
  default?: () => unknown;
  render?: (props: MotionRenderProps<Children>) => unknown;
}
