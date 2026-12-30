import type { Snippet } from "svelte";
import type { EventProps, NoEmits, SlotName, ValueProps } from "../contract.ts";

type Slot<Value> = NonNullable<Value> extends () => unknown ? Snippet : NonNullable<Value> extends (scope: infer Scope) => unknown ? Snippet<[Scope]> : never;

export type SvelteProps<Props, Emits = NoEmits, Slots = NoEmits> = ValueProps<Props> & EventProps<Emits> & { [Key in keyof Slots as SlotName<Key>]?: Slot<Slots[Key]> };
