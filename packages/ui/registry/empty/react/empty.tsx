import "../../core/vitehub.css";
import "../empty.css";
import { CircleAlert } from "lucide-react";
import type { HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { EmptyContentSlots, EmptyDescriptionSlots, EmptyHeaderSlots, EmptyMediaSlots, EmptyProps as EmptyContract, EmptySlots, EmptyTitleSlots } from "../types.ts";

export type EmptyProps = ReactProps<EmptyContract, NoEmits, EmptySlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "title">;
export type EmptyHeaderProps = ReactProps<NoEmits, NoEmits, EmptyHeaderSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type EmptyMediaProps = ReactProps<NoEmits, NoEmits, EmptyMediaSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type EmptyTitleProps = ReactProps<NoEmits, NoEmits, EmptyTitleSlots> & Omit<HTMLAttributes<HTMLHeadingElement>, "children">;
export type EmptyDescriptionProps = ReactProps<NoEmits, NoEmits, EmptyDescriptionSlots> & Omit<HTMLAttributes<HTMLParagraphElement>, "children">;
export type EmptyContentProps = ReactProps<NoEmits, NoEmits, EmptyContentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

export function EmptyHeader(props: EmptyHeaderProps) {
  return <div {...props} data-slot="empty-header" />;
}

export function EmptyMedia(props: EmptyMediaProps) {
  return <div {...props} data-slot="empty-media" />;
}

export function EmptyTitle(props: EmptyTitleProps) {
  return <h3 {...props} data-slot="empty-title" />;
}

export function EmptyDescription(props: EmptyDescriptionProps) {
  return <p {...props} data-slot="empty-description" />;
}

export function EmptyContent(props: EmptyContentProps) {
  return <div {...props} data-slot="empty-content" />;
}

export function Empty({ title, description, tone = "neutral", size = "md", variant = "ghost", icon, actions, children, ...rest }: EmptyProps) {
  return (
    <div {...rest} data-slot="empty" data-size={size} data-tone={tone} data-variant={variant}>
      {children ?? (
        <>
          <EmptyHeader role={tone === "error" ? "alert" : "status"}>
            {icon || tone === "error" ? <EmptyMedia aria-hidden="true">{icon ?? <CircleAlert />}</EmptyMedia> : null}
            {title ? <EmptyTitle>{title}</EmptyTitle> : null}
            {description ? <EmptyDescription>{description}</EmptyDescription> : null}
          </EmptyHeader>
          {actions ? <EmptyContent>{actions}</EmptyContent> : null}
        </>
      )}
    </div>
  );
}
