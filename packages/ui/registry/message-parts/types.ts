import type { UIMessage } from "ai";
import type { Block, Step } from "@vite-hub/ui/message-parts";

type Of<Union, Kind> = Extract<Union, { kind: Kind }>;
type UIPart = UIMessage["parts"][number];

export interface MessagePartsProps<Part extends UIPart = UIPart> {
  parts: Part[];
  streaming?: boolean;
}

export interface MessagePartsSlots<Part extends UIPart = UIPart> {
  markdown?: (props: { value: string; streaming: boolean }) => unknown;
  part?: (props: { index: number; part: Part }) => unknown;
  text?: (props: Of<Block<Part>, "text">) => unknown;
  reasoning?: (props: Of<Step<Part>, "reasoning">) => unknown;
  tool?: (props: Of<Step<Part>, "tool">) => unknown;
  source?: (props: Of<Step<Part>, "source">) => unknown;
  file?: (props: Of<Block<Part>, "file">) => unknown;
  step?: (props: Of<Block<Part>, "step-start">) => unknown;
  fallback?: (props: Of<Block<Part>, "other">) => unknown;
}
