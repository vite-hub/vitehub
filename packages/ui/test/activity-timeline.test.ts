// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";
import { ActivityTimeline, groupActivityByDay, mergeActivity } from "../src/components/activity-timeline.ts";
import type { ActivityTimelineEvent } from "../src/components/activity-timeline.ts";

const at = (day: number, hour: number) => new Date(Date.UTC(2026, 11, day, hour));
const pull: ActivityTimelineEvent[] = [
  { id: "p1", source: "pull_request", kind: "opened", at: at(17, 9), actor: { login: "leo", name: "Leo Park" }, summary: "opened pull request #128", url: "https://example.com/pull/128" },
  { id: "p2", source: "pull_request", kind: "review", at: at(18, 10), actor: { login: "mira" }, summary: "approved" },
];
const ticket: ActivityTimelineEvent[] = [
  { id: "t1", source: "ticket", kind: "state", at: at(17, 9).toISOString(), summary: "NOR-142 moved to In review" },
  { id: "t2", source: "ticket", kind: "opened", at: at(16, 8).getTime(), actor: { login: "mira", name: "Mira Chen" }, summary: "opened NOR-142" },
];
const others: ActivityTimelineEvent[] = [
  { id: "c1", source: "comment", at: at(18, 10), actor: { login: "max" }, summary: "commented on the preview" },
  { id: "k1", source: "check", at: at(17, 12), summary: "3 checks passed" },
];

const ids = (events: ActivityTimelineEvent[]) => events.map(event => event.id);
const slot = (name: string) => `[data-slot="activity-timeline-${name}"]`;

describe("mergeActivity", () => {
  it("merges the lists by time, newest first, and keeps the given order of equal times", () => {
    expect(ids(mergeActivity([pull, ticket, others]))).toEqual(["p2", "c1", "k1", "p1", "t1", "t2"]);
  });

  it("merges oldest first with the same order of equal times", () => {
    expect(ids(mergeActivity([pull, ticket, others], "oldest"))).toEqual(["t2", "p1", "t1", "k1", "p2", "c1"]);
  });

  it("returns a new list and accepts none", () => {
    const merged = mergeActivity([pull]);
    expect(merged).not.toBe(pull);
    expect(ids(pull)).toEqual(["p1", "p2"]);
    expect(mergeActivity([])).toEqual([]);
  });
});

describe("groupActivityByDay", () => {
  it("groups consecutive events by the day of a time zone", () => {
    const late = { id: "x", source: "check", at: Date.UTC(2026, 11, 17, 23, 30), summary: "late" };
    const next = { id: "y", source: "check", at: Date.UTC(2026, 11, 18, 0, 30), summary: "next" };
    expect(groupActivityByDay([next, late], "UTC").map(group => [group.day, ids(group.events)])).toEqual([["2026-12-18", ["y"]], ["2026-12-17", ["x"]]]);
    expect(groupActivityByDay([next, late], "Europe/Madrid").map(group => [group.day, ids(group.events)])).toEqual([["2026-12-18", ["y", "x"]]]);
  });
});

describe("ActivityTimeline", () => {
  it("lists the events of every source by day, with actor, text, time and link", () => {
    const wrapper = mount(ActivityTimeline, { props: { events: [...pull, ...ticket, ...others], timeZone: "UTC" } });

    expect(wrapper.attributes("data-slot")).toBe("activity-timeline");
    const days = wrapper.findAll(slot("day"));
    expect(days.map(day => day.get("h3").text())).toEqual(["Fri, Dec 18", "Thu, Dec 17", "Wed, Dec 16"]);
    expect(days.map(day => day.get("h3 time").attributes("datetime"))).toEqual(["2026-12-18", "2026-12-17", "2026-12-16"]);
    expect(days.map(day => day.findAll("li").length)).toEqual([2, 3, 1]);

    const events = wrapper.findAll(slot("event"));
    expect(events.map(event => event.attributes("data-source"))).toEqual(["pull_request", "comment", "check", "pull_request", "ticket", "ticket"]);
    expect(events[3]!.get(slot("actor")).text()).toBe("Leo Park");
    expect(events[3]!.get(slot("summary")).text()).toBe("opened pull request #128");
    expect(events[3]!.get("a").attributes("href")).toBe("https://example.com/pull/128");
    expect(events[3]!.get(`${slot("text")} time`).attributes("datetime")).toBe("2026-12-17T09:00:00Z");
    expect(events[2]!.find(slot("actor")).exists()).toBe(false);
    expect(events[2]!.find("a").exists()).toBe(false);
    expect(events.every(event => event.find(`${slot("icon")} svg`).exists())).toBe(true);
  });

  it("reads oldest first on request and takes the app's icon", () => {
    const wrapper = mount(ActivityTimeline, {
      props: { events: [...pull, ...ticket], order: "oldest", timeZone: "UTC" },
      slots: { icon: ({ event }: { event: ActivityTimelineEvent }) => h("b", event.source) },
    });
    expect(wrapper.findAll(slot("event")).map(event => event.get(slot("icon")).text())).toEqual(["ticket", "pull_request", "ticket", "pull_request"]);
  });

  it("tells the app which linked event the reader opened", async () => {
    const wrapper = mount(ActivityTimeline, { props: { events: pull, timeZone: "UTC" } });
    await wrapper.get("a").trigger("click");
    const [payload] = wrapper.emitted<[{ item: ActivityTimelineEvent; event: MouseEvent }]>("select")![0]!;
    expect(payload.item).toEqual(pull[0]);
    expect(payload.event).toBeInstanceOf(MouseEvent);
  });

  it("says so when there is no activity, and shows a skeleton while it loads", async () => {
    const wrapper = mount(ActivityTimeline, { props: { events: [] } });
    expect(wrapper.get(slot("empty")).text()).toBe("No activity yet");
    expect(wrapper.find("ol").exists()).toBe(false);

    await wrapper.setProps({ loading: true });
    expect(wrapper.attributes("aria-busy")).toBe("true");
    expect(wrapper.find(slot("empty")).exists()).toBe(false);
    expect(wrapper.findAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });
});
