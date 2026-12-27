import { getContext, setContext } from "svelte";

export interface MentionChips {
  readonly mentions: readonly string[];
  readonly self: string | undefined;
}

const key = Symbol("vitehub-comment-mentions");

export const provideMentionChips = (chips: MentionChips): MentionChips => setContext(key, chips);

export const useMentionChips = (): MentionChips | undefined => getContext<MentionChips | undefined>(key);
