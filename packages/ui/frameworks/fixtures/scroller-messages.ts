import type { UIMessage } from "ai";

const sentence = "The build ran out of memory while it generated the pages, so the deploy stopped. ";

export function message(id: string, role: UIMessage["role"], text: string): UIMessage {
  return { id, role, parts: [{ type: "text", ...(role === "assistant" ? { state: "done" as const } : {}), text }] };
}

export function initial(): UIMessage[] {
  return Array.from({ length: 12 }, (_, index) => message(`m${index}`, index % 2 === 0 ? "user" : "assistant", `Message ${index}. ${sentence.repeat(3)}`));
}

export function older(list: readonly UIMessage[], count: number): UIMessage[] {
  const start = list.length;
  return [...Array.from({ length: count }, (_, index) => message(`older${start + index}`, "user", `Older message ${start + index}. ${sentence.repeat(3)}`)), ...list];
}

export function extend(list: readonly UIMessage[], id: string, text: string): UIMessage[] {
  return list.map(item => item.id === id ? { ...item, parts: item.parts.map(part => part.type === "text" ? { ...part, text: part.text + text } : part) } : item);
}
