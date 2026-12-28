"use client";

import { ActivityTimeline, mergeActivity } from "../../activity-timeline/react/index.ts";
import { pull, ticket } from "../data.ts";

export function ActivityTimelineExample() {
  return (
    <div data-slot="example-activity-timeline">
      <ActivityTimeline events={mergeActivity([ticket, pull])} />
    </div>
  );
}
