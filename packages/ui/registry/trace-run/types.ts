export interface TraceRunStep {
  id: string;
  name: string;
  status: string;
  durationMs?: number;
  attributes?: Record<string, unknown>;
}

export interface TraceRunData {
  id: string;
  status: string;
  durationMs?: number;
  steps: TraceRunStep[];
}

export interface TraceRunProps<Run extends TraceRunData = TraceRunData> {
  run: Run;
  defaultOpen?: boolean;
}

export interface TraceRunSlots<Run extends TraceRunData = TraceRunData> {
  title?: (props: { run: Run }) => unknown;
  step?: (props: { step: Run["steps"][number] }) => unknown;
}
