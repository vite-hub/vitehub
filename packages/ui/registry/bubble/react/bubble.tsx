import "../../core/vitehub.css";
import "../bubble.css";
import type { HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { BubbleContentSlots, BubbleProps as BubbleContract, BubbleReactionsProps as BubbleReactionsContract, BubbleReactionsSlots, BubbleSlots } from "../types.ts";

type Rest = Omit<HTMLAttributes<HTMLDivElement>, "children">;

export type BubbleProps = ReactProps<BubbleContract, NoEmits, BubbleSlots> & Rest;
export type BubbleContentProps = ReactProps<NoEmits, NoEmits, BubbleContentSlots> & Rest;
export type BubbleGroupProps = ReactProps<NoEmits, NoEmits, BubbleSlots> & Rest;
export type BubbleReactionsProps = ReactProps<BubbleReactionsContract, NoEmits, BubbleReactionsSlots> & Rest;

export function Bubble({ align = "start", variant = "solid", tone = "neutral", ...rest }: BubbleProps) {
  return <div {...rest} data-slot="bubble" data-align={align} data-variant={variant} data-tone={tone} />;
}

export function BubbleContent({ render, children, ...rest }: BubbleContentProps) {
  const part = { ...rest, "data-slot": "bubble-content" };
  if (render !== undefined) return renderSlot(render, { props: part, children: () => children });
  return <div {...part}>{children}</div>;
}

export function BubbleGroup(props: BubbleGroupProps) {
  return <div {...props} data-slot="bubble-group" />;
}

export function BubbleReactions({ align = "end", side = "bottom", ...rest }: BubbleReactionsProps) {
  return <div {...rest} data-slot="bubble-reactions" data-align={align} data-side={side} />;
}
