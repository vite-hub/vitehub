import type { CommentActor, CommentUser } from "@vite-hub/comments/client";
import type { AvatarStackPerson } from "../avatar-stack/types.ts";

export const displayName = (user: CommentUser): string => user.name ?? user.id;

export function toPerson(user: CommentUser): AvatarStackPerson {
  return { id: user.id, image: user.image, name: displayName(user) };
}

export interface Written {
  author: CommentUser;
  actor?: CommentActor;
}

export const writerName = ({ author, actor }: Written): string =>
  actor ? `${actor.name ?? actor.id} (${displayName(author)})` : displayName(author);

export function writerPerson(written: Written): AvatarStackPerson {
  const { author, actor } = written;
  if (!actor) return toPerson(author);
  return { id: `${author.id}:${actor.id}`, image: actor.image, name: actor.name ?? actor.id };
}

export function plainText(body: string): string {
  let text = body
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, (_, mark: string) => String.fromCharCode(0xe000 + mark.charCodeAt(0)))
    .replace(/^\s*(?:```|~~~).*$/gm, "")
    .replace(/^\s*::+[\w-]*(?:\{[^}\n]*\})?\s*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/gm, "");
  for (let pass = 0; pass < 3; pass++) {
    text = text
      .replace(/(`+)([^`]+?)\1/g, "$2")
      .replace(/(\*\*|~~|\*)(?=\S)(.*?\S)\1/g, "$2")
      .replace(/(?<![\p{L}\p{N}_])(__|_)(?=\S)(.*?\S)\1(?![\p{L}\p{N}_])/gu, "$2");
  }
  return text
    .replace(/[\ue000-\ue07f]/g, (mark) => String.fromCharCode(mark.charCodeAt(0) - 0xe000))
    .replace(/\s+/g, " ")
    .trim();
}

export function excerpt(body: string, length = 60): string {
  const line = plainText(body);
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}
