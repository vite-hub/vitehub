import "../../core/vitehub.css";
import "../card.css";
import type { HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { CardActionSlots, CardContentSlots, CardDescriptionSlots, CardFooterSlots, CardHeaderSlots, CardProps as CardContract, CardSlots, CardTitleSlots } from "../types.ts";

export type CardProps = ReactProps<CardContract, NoEmits, CardSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type CardHeaderProps = ReactProps<NoEmits, NoEmits, CardHeaderSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type CardTitleProps = ReactProps<NoEmits, NoEmits, CardTitleSlots> & Omit<HTMLAttributes<HTMLHeadingElement>, "children">;
export type CardDescriptionProps = ReactProps<NoEmits, NoEmits, CardDescriptionSlots> & Omit<HTMLAttributes<HTMLParagraphElement>, "children">;
export type CardActionProps = ReactProps<NoEmits, NoEmits, CardActionSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type CardContentProps = ReactProps<NoEmits, NoEmits, CardContentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type CardFooterProps = ReactProps<NoEmits, NoEmits, CardFooterSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

export function Card({ variant = "outline", ...rest }: CardProps) {
  return <div {...rest} data-slot="card" data-variant={variant} />;
}

export function CardHeader(props: CardHeaderProps) {
  return <div {...props} data-slot="card-header" />;
}

export function CardTitle(props: CardTitleProps) {
  return <h3 {...props} data-slot="card-title" />;
}

export function CardDescription(props: CardDescriptionProps) {
  return <p {...props} data-slot="card-description" />;
}

export function CardAction(props: CardActionProps) {
  return <div {...props} data-slot="card-action" />;
}

export function CardContent(props: CardContentProps) {
  return <div {...props} data-slot="card-content" />;
}

export function CardFooter(props: CardFooterProps) {
  return <div {...props} data-slot="card-footer" />;
}
