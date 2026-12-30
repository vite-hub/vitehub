type ModelName<Key> = Key extends "modelValue" ? "value" : Key;
type EventName<Key extends string> = Key extends `update:${infer Model}` ? `on${Capitalize<ModelName<Model> & string>}Change` : `on${Capitalize<Key>}`;

export type SlotName<Key> = Key extends "default" ? "children" : Key;
export type ValueProps<Props> = { [Key in keyof Props as ModelName<Key>]: Props[Key] };
export type EventProps<Emits> = { [Key in keyof Emits & string as EventName<Key>]?: Emits[Key] extends unknown[] ? (...payload: Emits[Key]) => void : never };
export type NoEmits = Record<never, never>;
