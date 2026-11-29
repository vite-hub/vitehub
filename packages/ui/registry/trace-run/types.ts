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

export interface TraceRunProps {
  run: TraceRunData;
  defaultOpen?: boolean;
}

export interface TraceRunSlots {
  title?: (props: { run: TraceRunData }) => unknown;
  step?: (props: { step: TraceRunStep }) => unknown;
}
