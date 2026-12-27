"use client";

import "../../core/vitehub.css";
import "../message-parts.css";
import { MessageParts as MessagePartsRenderer } from "comark-ui/chat/react";
import type { MessagePartsRender } from "comark-ui/chat/react";
import type { HTMLAttributes, ReactNode } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { Markdown, MarkdownImage } from "../../markdown/react/index.ts";
import { imageOf } from "../image.ts";
import type { MessagePartsProps as MessagePartsContract, MessagePartsSlots } from "../types.ts";

export type MessagePartsProps = ReactProps<MessagePartsContract, NoEmits, MessagePartsSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | keyof MessagePartsSlots>;

function forward<Scope>(slot: ReactNode | ((scope: Scope) => ReactNode)): ((scope: Scope) => ReactNode) | undefined {
  return slot === undefined ? undefined : (scope) => renderSlot(slot, scope);
}

export function MessageParts({ parts, streaming = false, markdown, part, text, reasoning, tool, source, file, step, fallback, ...rest }: MessagePartsProps) {
  const render: MessagePartsRender = {
    markdown: forward(markdown) ?? (({ value, streaming: live }) => <Markdown value={value} streaming={live} />),
    file: forward(file) ?? ((block) => {
      const src = imageOf(block);
      return src ? <MarkdownImage src={src} alt={block.name} /> : undefined;
    }),
    part: forward(part),
    text: forward(text),
    reasoning: forward(reasoning),
    tool: forward(tool),
    source: forward(source),
    step: forward(step),
    fallback: forward(fallback),
  };
  return <MessagePartsRenderer {...rest} data-slot="message-parts" parts={parts} streaming={streaming} render={render} />;
}
