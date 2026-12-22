// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";
import { TicketView } from "../src/components/ticket-view.ts";
import type { TicketViewTicket } from "../src/components/ticket-view.ts";

const states: TicketViewTicket["states"] = [
  { id: "s1", name: "Todo", type: "unstarted" },
  { id: "s2", name: "In progress", type: "started" },
  { id: "s3", name: "In review", type: "started" },
  { id: "s4", name: "Done", type: "completed" },
];

const ticket: TicketViewTicket = {
  ref: { source: "linear", key: "NOR-142" },
  sourceName: "Linear",
  url: "https://example.com/NOR-142",
  title: "Month range selects the first day of the next month",
  state: states[2]!,
  states,
  assignees: [{ id: "1", login: "leo", name: "Leo Park" }, { id: "2", login: "mira" }],
  priority: { level: "high", name: "High" },
  labels: [{ name: "bug", colour: "d73a4a" }],
  checklist: [{ id: "c1", text: "The range ends on the last day", done: true }, { id: "c2", text: "The week view keeps its range", done: false }],
  pullRequests: [{ title: "Fix the month range", state: "open", url: "https://example.com/pull/128", ref: { number: "128", repo: { owner: "acme", name: "calendar" } } }, { title: "Only a title", state: "merged" }],
};

const slot = (name: string) => `[data-slot="ticket-view-${name}"]`;

describe("TicketView", () => {
  it("shows the source, key, title, people, priority, labels and linked pull requests", () => {
    const wrapper = mount(TicketView, { props: { ticket }, slots: { description: () => h("p", "Rendered by the app") } });

    expect(wrapper.attributes("data-slot")).toBe("ticket-view");
    expect(wrapper.get(slot("source")).text()).toBe("Linear");
    const key = wrapper.get(slot("key"));
    expect(key.text()).toBe("NOR-142");
    expect(key.attributes("href")).toBe(ticket.url);
    expect(key.attributes("aria-label")).toBe("Open NOR-142 in Linear");
    expect(wrapper.get("h2").text()).toBe(ticket.title);
    expect(wrapper.get(slot("description")).text()).toBe("Rendered by the app");
    expect(wrapper.findAll(slot("person-name")).map(person => person.text())).toEqual(["Leo Park", "mira"]);
    expect(wrapper.get(`${slot("priority")} dd`).text()).toBe("High");
    expect(wrapper.get(slot("priority")).attributes("data-level")).toBe("high");
    expect(wrapper.findAll(slot("label")).map(label => [label.text(), label.attributes("style")])).toEqual([["bug", "--vh-label-color: #d73a4a;"]]);
    const pulls = wrapper.findAll(slot("pull-request"));
    expect(pulls.map(pull => pull.text())).toEqual(["acme/calendar #128Fix the month rangeOpen", "Only a titleMerged"]);
    expect(pulls[0]!.get("a").attributes("href")).toBe("https://example.com/pull/128");
    expect(pulls[1]!.find("a").exists()).toBe(false);
    expect(pulls[1]!.get("button").attributes("type")).toBe("button");
  });

  it("tells the app which linked pull request the reader opened, with or without a link", async () => {
    const wrapper = mount(TicketView, { props: { ticket } });
    const links = wrapper.findAll(slot("pull-request-link"));
    await links[1]!.trigger("click");
    await links[0]!.trigger("click");
    const opened = wrapper.emitted<[{ pullRequest: TicketViewTicket["pullRequests"][number]; event: MouseEvent }]>("open")!;
    expect(opened.map(([request]) => request.pullRequest)).toEqual([ticket.pullRequests[1], ticket.pullRequests[0]]);
    expect(opened[0]![0].event).toBeInstanceOf(MouseEvent);
  });

  it("shows the state against the ordered states, read-only without the capability", () => {
    const wrapper = mount(TicketView, { props: { ticket } });

    const steps = wrapper.findAll(slot("state"));
    expect(wrapper.get(slot("states")).element.tagName).toBe("OL");
    expect(steps.map(step => [step.text(), step.attributes("aria-current")])).toEqual([["Todo", undefined], ["In progress", undefined], ["In review", "step"], ["Done", undefined]]);
    expect(wrapper.find(`${slot("states")} button`).exists()).toBe(false);
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false);
    expect(wrapper.findAll(slot("checklist-item")).map(item => [item.text(), item.attributes("data-done")])).toEqual([["The range ends on the last day", ""], ["The week view keeps its range", undefined]]);
    expect(wrapper.findAll(`${slot("checklist-item")} [role="img"]`).map(icon => icon.attributes("aria-label"))).toEqual(["Done", "Not done"]);
  });

  it("moves the ticket to another state only when allowed, and leaves the write to the app", async () => {
    const wrapper = mount(TicketView, { props: { ticket, canSetState: true } });

    expect(wrapper.get(slot("states")).attributes("role")).toBe("group");
    expect(wrapper.get(slot("states")).attributes("aria-label")).toBe("Ticket state");
    const buttons = wrapper.findAll(`${slot("states")} button`);
    expect(buttons.map(button => button.attributes("aria-pressed"))).toEqual(["false", "false", "true", "false"]);
    await buttons[2]!.trigger("click");
    expect(wrapper.emitted("move")).toBeUndefined();
    await buttons[3]!.trigger("click");
    expect(wrapper.emitted("move")).toEqual([[{ state: states[3] }]]);
    expect(buttons.map(button => button.attributes("aria-pressed"))).toEqual(["false", "false", "true", "false"]);
  });

  it("checks an item only when allowed, and keeps the box as the ticket says", async () => {
    const wrapper = mount(TicketView, { props: { ticket, canCheck: true } });

    const boxes = wrapper.findAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes.map(box => box.element.checked)).toEqual([true, false]);
    await boxes[1]!.setValue(true);
    expect(wrapper.emitted("check")).toEqual([[{ item: ticket.checklist[1], done: true }]]);
    expect(boxes[1]!.element.checked).toBe(false);

    await wrapper.setProps({ busy: true });
    expect(boxes.every(box => box.element.disabled)).toBe(true);
  });

  it("renders partial data without empty rows", () => {
    const bare: TicketViewTicket = { ref: { source: "github", key: "acme/app#12" }, sourceName: "GitHub", title: "A ticket", state: states[0]!, states: [], assignees: [], labels: [], checklist: [], pullRequests: [] };
    const wrapper = mount(TicketView, { props: { ticket: bare } });

    expect(wrapper.get(slot("key")).element.tagName).toBe("SPAN");
    expect(wrapper.findAll(slot("state")).map(step => step.text())).toEqual(["Todo"]);
    for (const part of ["description", "assignees", "priority", "labels", "pull-requests", "checklist"]) expect(wrapper.find(slot(part)).exists(), part).toBe(false);
  });

  it("shows a skeleton while it loads", () => {
    const wrapper = mount(TicketView, { props: { loading: true } });
    expect(wrapper.attributes("aria-busy")).toBe("true");
    expect(wrapper.findAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });
});
