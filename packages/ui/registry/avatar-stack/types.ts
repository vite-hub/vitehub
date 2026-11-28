// Named after the presence stacks of Liveblocks, Kibo UI, and Supabase UI, which all call it `AvatarStack`.

/** One person in the stack. A Realtime `people` entry fits as it is. */
export interface AvatarStackPerson {
  id: string;
  name: string;
  image?: string;
  /** The person's presence color, `#RRGGBB`. The `outline` variant rings the avatar with it, to match their caret. */
  color?: string;
}

export type AvatarStackSize = "sm" | "md" | "lg";
/** `solid` puts the avatars on the background. `outline` rings each one in the person's presence color. */
export type AvatarStackVariant = "solid" | "outline";

export interface AvatarStackProps {
  /** Each person once: entries with the same `id` (a person in two tabs) show one avatar. */
  people: AvatarStackPerson[];
  /** The most items to show, counting the "+N" item, as in Liveblocks. `null` shows everyone. */
  max?: number | null;
  size?: AvatarStackSize;
  variant?: AvatarStackVariant;
}
