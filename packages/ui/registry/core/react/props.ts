import { useState } from "react";
import type { ReactNode } from "react";
import type { EventProps, NoEmits, SlotName, ValueProps } from "../contract.ts";

type Slot<Value> = NonNullable<Value> extends () => unknown ? ReactNode : NonNullable<Value> extends (scope: infer Scope) => unknown ? ReactNode | ((scope: Scope) => ReactNode) : never;

export type ReactProps<Props, Emits = NoEmits, Slots = NoEmits> = ValueProps<Props> & EventProps<Emits> & { [Key in keyof Slots as SlotName<Key>]?: Slot<Slots[Key]> };

export function useModel<Value>(controlled: Value | undefined, initial: Value, onChange?: (value: Value) => void): [Value, (next: Value) => void] {
  const [local, setLocal] = useState(initial);
  return [controlled === undefined ? local : controlled, (next) => {
    setLocal(next);
    onChange?.(next);
  }];
}

export function renderSlot<Scope>(slot: ReactNode | ((scope: Scope) => ReactNode), scope: Scope): ReactNode {
  return typeof slot === "function" ? slot(scope) : slot;
}
