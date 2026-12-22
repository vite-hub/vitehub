"use client";

import "../motion.css";
import { createMotionList, morphText, rollNumber, swapIcon } from "@vite-hub/ui/motion";
import type { MotionList as MotionListHandle } from "@vite-hub/ui/motion";
import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode, Ref } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { assignRef } from "../../core/react/refs.ts";
import type { MorphTextProps as MorphTextContract, MorphTextSlots, MotionListProps as MotionListContract, MotionListSlots, RollNumberProps as RollNumberContract, RollNumberSlots, SwapIconProps as SwapIconContract, SwapIconSlots } from "../types.ts";

type Attributes = Omit<ComponentProps<"span">, "children">;
export type MorphTextProps = ReactProps<MorphTextContract, NoEmits, MorphTextSlots<ReactNode>> & Attributes;
export type RollNumberProps = ReactProps<RollNumberContract, NoEmits, RollNumberSlots<ReactNode>> & Attributes;
export type SwapIconProps = ReactProps<SwapIconContract, NoEmits, SwapIconSlots>;
export type MotionListProps = ReactProps<MotionListContract, NoEmits, MotionListSlots<ReactNode>> & Omit<ComponentProps<"div">, "children">;

function useMotionElement(caller: Ref<HTMLElement> | undefined, text: string) {
  const element = useRef<HTMLElement>(null);
  const latest = useRef({ caller, text });
  latest.current = { caller, text };
  const attach = useCallback((next: HTMLElement | null) => {
    if (next && element.current && next !== element.current) next.textContent = latest.current.text;
    if (next) element.current = next;
    assignRef(latest.current.caller, next);
  }, []);
  return [element, attach] as const;
}

export function MorphText({ text, render, ref, ...rest }: MorphTextProps) {
  const [seed] = useState(text);
  const [element, attach] = useMotionElement(ref, text);
  useEffect(() => {
    if (element.current) morphText(element.current, text);
  }, [element, text]);
  const part = { ...rest, "data-slot": "morph-text", ref: attach };
  return render ? renderSlot(render, { props: part, children: seed }) : <span {...part}>{seed}</span>;
}

export function RollNumber({ value, format, text, render, ref, style, ...rest }: RollNumberProps) {
  const show = (next: number) => text ?? (format ?? String)(next);
  const [seed] = useState(() => show(value));
  const [element, attach] = useMotionElement(ref, show(value));
  useEffect(() => {
    if (element.current) rollNumber(element.current, value, (next) => text ?? (format ?? String)(next));
  }, [element, value, text, format]);
  const part = { ...rest, "data-slot": "roll-number", style: { ...style, fontVariantNumeric: "tabular-nums" }, ref: attach };
  return render ? renderSlot(render, { props: part, children: seed }) : <span {...part}>{seed}</span>;
}

export function SwapIcon({ name, exit, enter, spin = false, children }: SwapIconProps) {
  const container = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState({ icons: [{ key: 0, name, spin }], latest: 0, name, spin });
  if (shown.name !== name || shown.spin !== spin) setShown({ icons: [...shown.icons, { key: shown.latest + 1, name, spin }], latest: shown.latest + 1, name, spin });
  useLayoutEffect(() => {
    const element = container.current?.querySelector(`[data-icon-key="${shown.latest}"]`);
    if (!shown.latest || !container.current || !element) return;
    swapIcon(container.current, element, {
      exit,
      enter,
      onRemove: (old) => {
        const gone = Number(old.getAttribute("data-icon-key"));
        setShown((current) => ({ ...current, icons: current.icons.filter((icon) => icon.key !== gone) }));
      },
    });
  }, [shown.latest]);
  return (
    <span ref={container} data-slot="swap-icon" aria-hidden="true" style={{ display: "inline-flex", flexShrink: 0 }}>
      {shown.icons.map((icon) => (
        <span key={icon.key} data-slot="swap-icon-item" data-icon-key={icon.key} data-spin={icon.spin ? "" : undefined} style={{ display: "inline-flex" }}>
          {renderSlot(children, { name: icon.name, spin: icon.spin })}
        </span>
      ))}
    </span>
  );
}

class MotionListRoot extends Component<Omit<MotionListProps, "ref"> & { root: MotionListProps["ref"] }> {
  private list: MotionListHandle | undefined;

  private attach = (next: HTMLElement | null) => {
    this.list?.destroy();
    this.list = next ? createMotionList(next) : undefined;
    assignRef(this.props.root, next);
  };

  override getSnapshotBeforeUpdate() {
    this.list?.measure();
    return null;
  }

  override componentDidUpdate() {
    this.list?.play({ origin: this.props.origin, target: this.props.target?.() });
  }

  override render() {
    const { origin: _origin, target: _target, root: _root, render, children, ...rest } = this.props;
    const part = { ...rest, "data-slot": "motion-list", ref: this.attach };
    return render ? renderSlot(render, { props: part, children }) : <div {...part}>{children}</div>;
  }
}

export function MotionList({ ref, ...rest }: MotionListProps) {
  return <MotionListRoot {...rest} root={ref} />;
}
