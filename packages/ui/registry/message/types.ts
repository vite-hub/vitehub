export type MessageAlign = "start" | "end";

export interface MessageProps {
  align?: MessageAlign;
}

export interface MessageSlots {
  default?: () => unknown;
}
