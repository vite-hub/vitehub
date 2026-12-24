import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceLine, TraceTitle } from "../../trace/react/index.ts";

export function TraceExample() {
  return (
    <div data-slot="example-trace" style={{ maxWidth: "32rem" }}>
      <Trace>
        <TraceLine>
          <TraceTitle>Read the schedule</TraceTitle>
          <TraceDescription>12 ms</TraceDescription>
        </TraceLine>
        <TraceCollapsible defaultOpen>
          <TraceCollapsibleTrigger>
            <TraceLine status="running">
              <TraceTitle>Send the digest</TraceTitle>
              <TraceDescription>Working</TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <TraceLine status="pending">
              <TraceTitle>Render the email</TraceTitle>
            </TraceLine>
          </TraceCollapsibleContent>
        </TraceCollapsible>
        <TraceLine status="error">
          <TraceTitle>Post to Slack</TraceTitle>
          <TraceDescription>Failed</TraceDescription>
        </TraceLine>
      </Trace>
    </div>
  );
}
