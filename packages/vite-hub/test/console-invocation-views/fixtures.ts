import type { TraceEventLogEntry } from "@vite-hub/runtime";
import type { DOMWrapper, VueWrapper } from "@vue/test-utils";
import type { AgentInvocationView } from "../../src/console/runtime/components/invocation/types.ts";

export const timestamp = "2026-08-22T00:00:00.000Z";

export type Event = Omit<TraceEventLogEntry, "sequence" | "timestamp"> & { sequence?: number; timestamp?: string };

export function invocation(events: readonly Event[] = [], fields: Partial<Omit<AgentInvocationView, "observations">> = {}): AgentInvocationView {
  return {
    createdAt: timestamp,
    id: "invocation",
    status: "completed",
    traceId: "trace",
    updatedAt: timestamp,
    ...fields,
    observations: events.map((event, index) => ({ ...event, sequence: event.sequence ?? index + 1, timestamp: event.timestamp ?? timestamp })),
  };
}

export function event(name: string, attributes: Record<string, unknown> = {}, fields: Partial<Event> = {}): Event {
  return { attributes, name, type: name.endsWith(".error") ? "error" : "run", ...fields };
}

export function message(role: string, content: string, attributes: Record<string, unknown> = {}, fields: Partial<Event> = {}): Event {
  return event("agent.message", { "message.content": content, "message.role": role, ...attributes }, fields);
}

export function delta(role: string, content: string, attributes: Record<string, unknown> = {}, fields: Partial<Event> = {}): Event {
  return event("agent.message.delta", { "message.content": content, "message.role": role, ...attributes }, fields);
}

export function tool(phase: string, id: string, name: string, attributes: Record<string, unknown> = {}, fields: Partial<Event> = {}): Event {
  return event(`agent.tool.${phase}`, { "tool.id": id, "tool.name": name, ...attributes }, fields);
}

export function delivery(attributes: Record<string, unknown>, fields: Partial<Event> = {}): Event {
  return event("agent.channel.delivery", attributes, fields);
}

export function input(messages: readonly (readonly [role: string, text: string])[], attributes: Record<string, unknown> = {}, name = "agent.invocation.started"): Event {
  return event(name, {
    "input.messages": messages.map(([role, text], index) => ({ id: `${role}-${index}`, parts: [{ text, type: "text" }], role })),
    ...attributes,
  });
}

type Wrapper = Pick<DOMWrapper<Element>, "find" | "findAll" | "get">;

export async function openDetails(details: Pick<DOMWrapper<Element>, "element" | "trigger">): Promise<void> {
  if (!(details.element instanceof HTMLDetailsElement)) throw new TypeError("Expected a details element");
  details.element.open = true;
  await details.trigger("toggle");
}

export async function openWork(wrapper: Wrapper): Promise<void> {
  await openDetails(wrapper.get(".vh-invocation-work__details"));
}

export function threadRows(wrapper: Wrapper): string[] {
  return wrapper.findAll(".vh-invocation-activities > li").map(row => {
    for (const kind of ["history", "message", "work"]) if (row.classes().includes(`vh-invocation-${kind}`)) return kind;
    return row.attributes("data-kind") ?? "unknown";
  });
}

export function messageBodies(wrapper: Wrapper, role?: string, scope: "all" | "thread" | "work" = "all"): string[] {
  const prefix = scope === "thread" ? ".vh-invocation-activities > " : scope === "work" ? ".vh-invocation-work__activities " : "";
  return wrapper.findAll(`${prefix}.vh-invocation-message${role ? `[data-role="${role}"]` : ""}`)
    .map(item => item.get(".vh-invocation-message__body").text());
}

export function messageAuthors(wrapper: Wrapper): string[] {
  return wrapper.findAll(".vh-invocation-message__role").map(role => role.text());
}

export function workText(wrapper: Wrapper): string {
  return wrapper.get(".vh-invocation-work__activities").text();
}

export function workTitle(wrapper: Wrapper): string {
  return wrapper.get(".vh-invocation-work__title").text();
}

export function receipts(wrapper: Wrapper): DOMWrapper<Element>[] {
  return wrapper.findAll('.vh-invocation-work__activities [data-kind="delivery"]');
}

export function activityTitles(wrapper: Wrapper): string[] {
  return wrapper.findAll(".vh-invocation-event__title").map(title => title.text());
}

export function notices(wrapper: Wrapper): string[] {
  return wrapper.findAll(".vh-invocation-event__notice").map(notice => notice.text());
}

export function runSummary(inspector: Wrapper): Record<string, string> {
  return Object.fromEntries(inspector.findAll(".vh-invocation-inspector__metrics > div, .vh-invocation-inspector__usage .vh-invocation-inspector__list > div").map(row => [row.get("dt").text(), row.get("dd").text()]));
}

export function setupGroup(inspector: Wrapper, heading: string): DOMWrapper<Element> | undefined {
  return inspector.findAll(".vh-invocation-inspector__group").find(group => {
    const label = group.find(".vh-invocation-inspector__group-heading strong");
    return label.exists() && label.text() === heading;
  });
}

export function underfilled(wrapper: VueWrapper): void {
  Object.defineProperties(wrapper.get("nav").element, {
    clientHeight: { configurable: true, value: 400 },
    scrollHeight: { configurable: true, value: 200 },
    scrollTop: { configurable: true, value: 0 },
  });
}

export function clipboard(writeText: ((text: string) => Promise<void>) | undefined): void {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: writeText ? { writeText } : undefined });
}
