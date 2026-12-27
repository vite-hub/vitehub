import { useState } from "react";
import { ActivityTimeline, mergeActivity } from "../../.generated/react/components/vitehub/activity-timeline/index.ts";
import type { ActivityTimelineEvent } from "../../.generated/react/components/vitehub/activity-timeline/index.ts";

const mira = { login: "mira", name: "Mira Chen" };
const ticket: ActivityTimelineEvent[] = [
  { id: "t1", source: "ticket", kind: "opened", at: "2025-12-16T08:00:00Z", actor: mira, summary: "opened NOR-142" },
  { id: "t2", source: "ticket", kind: "state", at: Date.UTC(2025, 11, 17, 9), summary: "NOR-142 moved to In review" },
];
const pull: ActivityTimelineEvent[] = [
  { id: "p1", source: "pull_request", kind: "opened", at: new Date("2025-12-17T23:30:00Z"), actor: { login: "leo", name: "Leo Park" }, summary: "opened pull request #128" },
  { id: "p2", source: "pull_request", at: "2025-12-18T10:00:00Z", actor: { login: "ana" }, summary: "approved" },
];
const others: ActivityTimelineEvent[] = [
  { id: "k1", source: "check", at: "2025-12-18T00:30:00Z", summary: "3 checks passed" },
  { id: "d1", source: "deploy", at: "2025-12-18T11:00:00Z", summary: "deployed to staging" },
  { id: "x1", source: "constructor", at: "2025-12-18T12:00:00Z", summary: "a source named like an object method" },
];
const merged = mergeActivity([ticket, pull, others]);
const choices: ActivityTimelineEvent[] = [
  { id: "button", source: "comment", at: "2025-12-18T10:00:00Z", summary: "selectable", selectable: true },
  { id: "link", source: "pull_request", at: "2025-12-18T10:05:00Z", summary: "with a link", url: "#pull-128" },
  { id: "both", source: "pull_request", at: "2025-12-18T10:10:00Z", summary: "link and selectable", url: "#both", selectable: true },
  { id: "plain", source: "check", at: "2025-12-18T10:15:00Z", summary: "plain" },
];

export function ActivityTimelineExample() {
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <div data-slot="example-activity-timeline" style={{ maxWidth: "28rem" }}>
      <div data-slot="example-merged"><ActivityTimeline events={merged} /></div>
      <div data-slot="example-newest"><ActivityTimeline events={merged} order="newest" timeZone="Europe/Madrid" label="Newest first" className="example-class" /></div>
      <div data-slot="example-loading"><ActivityTimeline events={merged} loading /></div>
      <div data-slot="example-empty"><ActivityTimeline events={[]} /></div>
      <div data-slot="example-empty-label"><ActivityTimeline events={[]} emptyLabel="Nothing here" /></div>
      <div data-slot="example-empty-slot"><ActivityTimeline events={[]} empty={<p data-slot="example-note">Quiet</p>} /></div>
      <div data-slot="example-icons">
        <ActivityTimeline events={choices.slice(0, 2)} icon={({ event }) => <b data-slot="example-icon">{event.id}</b>} />
      </div>
      <div data-slot="example-select">
        <ActivityTimeline events={choices} label="Choices" onSelect={({ item, event }) => setSelected((list) => [...list, `${item.id} ${event instanceof MouseEvent}`])} />
      </div>
      <output data-slot="example-selected">{`Selected: ${selected.join(", ")}`}</output>
    </div>
  );
}
