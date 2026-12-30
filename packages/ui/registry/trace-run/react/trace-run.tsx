"use client";

import "../../core/vitehub.css";
import "../trace-run.css";
import { Circle, CircleCheck, CircleDashed, CircleMinus, CircleX } from "lucide-react";
import { useState } from "react";
import type { ComponentType, HTMLAttributes, ReactNode } from "react";
import { payloadText } from "../../../../internal/src/payload-text.ts";
import { CodeBlock, CodeBlockContent } from "../../code-block/react/index.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { NoEmits } from "../../core/contract.ts";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "../../trace/react/index.ts";
import { attributesOf, describeStatus, lineStatus } from "../format.ts";
import type { TraceRunData, TraceRunProps as TraceRunContract, TraceRunSlots, TraceRunStep } from "../types.ts";

export type TraceRunProps<Run extends TraceRunData = TraceRunData> = ReactProps<TraceRunContract<Run>, NoEmits, TraceRunSlots<Run>> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "title">;

const icons: Record<string, ComponentType> = { cancelled: CircleMinus, completed: CircleCheck, failed: CircleX, running: CircleDashed };

function StatusLine({ item, title }: { item: { status: string; durationMs?: number }; title: ReactNode }) {
  const Icon = Object.hasOwn(icons, item.status) ? icons[item.status]! : Circle;
  return (
    <TraceLine status={lineStatus(item.status)}>
      <TraceIcon><Icon /></TraceIcon>
      <TraceTitle>{title}</TraceTitle>
      <TraceDescription>{describeStatus(item.status, item.durationMs)}</TraceDescription>
    </TraceLine>
  );
}

function Step({ step }: { step: TraceRunStep }) {
  const [opened, setOpened] = useState(false);
  const attributes = attributesOf(step);
  const line = <StatusLine item={step} title={step.name} />;
  if (!attributes) return <div aria-label={step.name} data-trace-step={step.status} role="group">{line}</div>;
  return (
    <TraceCollapsible aria-label={step.name} data-trace-step={step.status} onOpenChange={(open) => { if (open) setOpened(true); }} role="group">
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        {opened ? <CodeBlock size="sm"><CodeBlockContent wrap>{payloadText(attributes)}</CodeBlockContent></CodeBlock> : null}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export function TraceRun<Run extends TraceRunData>({ run, defaultOpen = false, title, step, ...rest }: TraceRunProps<Run>) {
  return (
    <div {...rest} data-slot="trace-run" data-run-status={run.status}>
      <TraceCollapsible defaultOpen={defaultOpen}>
        <TraceCollapsibleTrigger>
          <StatusLine item={run} title={title === undefined ? `Trace ${run.id}` : renderSlot(title, { run })} />
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          {run.steps.length === 0
            ? <TraceLine status="pending"><TraceTitle>No steps recorded.</TraceTitle></TraceLine>
            : (
              <Trace>
                {run.steps.map((item) => step === undefined
                  ? <Step key={item.id} step={item} />
                  : <div key={item.id} aria-label={item.name} data-trace-step={item.status} role="group">{renderSlot(step, { step: item })}</div>)}
              </Trace>
            )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </div>
  );
}
