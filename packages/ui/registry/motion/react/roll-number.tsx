"use client";

import "../motion.css";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode, Ref } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { assignRef } from "../../core/react/refs.ts";
import type { RollNumberProps as RollNumberContract, RollNumberSlots } from "../types.ts";

type Attributes = Omit<ComponentProps<"span">, "children">;
export type RollNumberProps = ReactProps<RollNumberContract, NoEmits, RollNumberSlots<ReactNode>> & Attributes;

type RollNumberFn = typeof import("../../../src/motion/helpers/number.ts").rollNumber;

let loadedRollNumber: RollNumberFn | undefined;
let pendingRollNumber: Promise<RollNumberFn> | undefined;

function loadRollNumber(): Promise<RollNumberFn> {
  return (pendingRollNumber ??= import("../../../src/motion/helpers/number.ts").then(
    (motion) => (loadedRollNumber = motion.rollNumber),
    (error) => {
      pendingRollNumber = undefined;
      throw error;
    },
  ));
}

function isMotionOff(element: Element): boolean {
  let node: Element | null = element;
  while (node) {
    if (node.closest('[data-motion="none"]')) return true;
    const root = node.getRootNode();
    node = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}

export function RollNumber({ value, format, text, render, ref, ...rest }: RollNumberProps) {
  const show = (next: number) => text ?? (format ?? String)(next);
  const [seed] = useState(() => show(value));
  const element = useRef<HTMLElement>(null);
  const state = useRef<{ shownValue: number; shownText: string; seededRoot: HTMLElement | undefined; runId: number }>({
    shownValue: value,
    shownText: seed,
    seededRoot: undefined,
    runId: 0,
  });
  const latest = useRef<{ caller: Ref<HTMLElement> | undefined; value: number; format: RollNumberProps["format"]; text: RollNumberProps["text"] }>({ caller: ref, value, format, text });
  latest.current = { caller: ref, value, format, text };

  const attach = useCallback((next: HTMLElement | null) => {
    if (next && element.current && next !== element.current) {
      const currentText = latest.current.text ?? (latest.current.format ?? String)(latest.current.value);
      next.textContent = currentText;
      state.current.shownValue = latest.current.value;
      state.current.shownText = currentText;
      state.current.seededRoot = undefined;
    }
    if (next) element.current = next;
    assignRef(latest.current.caller, next);
  }, []);

  useEffect(() => {
    let active = true;
    const root = element.current;
    if (!root) return;
    const nextText = text ?? (format ?? String)(value);
    const generation = ++state.current.runId;
    if (nextText === state.current.shownText && value === state.current.shownValue) return;
    const prevValue = state.current.shownValue;
    const prevText = state.current.shownText;
    const formatValue = (next: number) => text ?? (format ?? String)(next);
    const setPlainText = () => {
      if (root.textContent !== nextText) root.textContent = nextText;
      state.current.shownValue = value;
      state.current.shownText = nextText;
    };
    const applyRoll = (roll: RollNumberFn) => {
      if (state.current.seededRoot !== root) {
        roll(root, prevValue, () => prevText);
        state.current.seededRoot = root;
      }
      roll(root, value, formatValue);
      state.current.shownValue = value;
      state.current.shownText = formatValue(value);
    };
    if (loadedRollNumber) {
      applyRoll(loadedRollNumber);
      return;
    }
    if (!root.isConnected || typeof requestAnimationFrame !== "function" || isMotionOff(root)) {
      setPlainText();
      return;
    }
    void loadRollNumber().then(
      (roll) => {
        if (!active || generation !== state.current.runId || element.current !== root) return;
        applyRoll(roll);
      },
      () => {
        if (!active || generation !== state.current.runId || element.current !== root) return;
        setPlainText();
      },
    );
    return () => {
      active = false;
    };
  }, [value, text, format]);

  const part = { ...rest, "data-slot": "roll-number", ref: attach };
  return render ? renderSlot(render, { props: part, children: seed }) : <span {...part}>{seed}</span>;
}
