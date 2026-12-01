import type { UIMessage } from "ai";
import type { Block, MessagePart, Step } from "@vite-hub/ui/message-parts";

type Of<Union, Kind> = Extract<Union, { kind: Kind }>;

export interface MessagePartsProps {
  parts: UIMessage["parts"];
  streaming?: boolean;
}

export interface MessagePartsSlots {
  markdown?: (props: { value: string; streaming: boolean }) => unknown;
  part?: (props: { index: number; part: MessagePart }) => unknown;
  text?: (props: Of<Block, "text">) => unknown;
  reasoning?: (props: Of<Step, "reasoning">) => unknown;
  tool?: (props: Of<Step, "tool">) => unknown;
  source?: (props: Of<Step, "source">) => unknown;
  file?: (props: Of<Block, "file">) => unknown;
  step?: (props: Of<Block, "step-start">) => unknown;
  fallback?: (props: Of<Block, "other">) => unknown;
}
