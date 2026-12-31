import type { ComarkPlugin } from "comark";
import { foldName, hasMention, rankMentionName, type CommentUser } from "@vite-hub/comments/client";
import type MarkdownIt from "markdown-it";
import { displayName } from "../../registry/comments/person.ts";

/** The tag of a mention chip in a rendered message. */
export const mentionTag = "comment-mention";

const mentionLead = /[\s([{"'“]/u;

/** The `@…` at the caret: where its `@` sits and the words after it. Names have spaces, so the query may too. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | undefined {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("@");
  if (start < 0 || (start > 0 && !mentionLead.test(before[start - 1]!))) return undefined;
  const query = before.slice(start + 1);
  if (query.length > 40 || /^\s|\n|\s{2}|@/u.test(query)) return undefined;
  return { start, query };
}

export interface RankPeopleOptions {
  /** Ids of people in the conversation. They come first in each group. */
  participants?: readonly string[];
  /** The id of the signed-in user, who is never suggested. */
  exclude?: string;
  limit?: number;
}

/**
 * The name that a mention of `person` writes: their name, or their username when someone else of `people` has the same
 * name, so the text tells them apart.
 */
export function mentionName(person: CommentUser, people: readonly CommentUser[]): string {
  const name = displayName(person);
  if (!person.username) return name;
  const shared = !person.name || people.some((other) => other.id !== person.id && foldName(displayName(other)) === foldName(name));
  return shared ? person.username : name;
}

/** The name of `person` that `body` mentions: any of `written`, then the name, then the username, which can be the first word of the name. */
export function mentionedAs(body: string, person: CommentUser | undefined, written: readonly (string | undefined)[] = []): string | undefined {
  return [...written, person && displayName(person), person?.username].find((name) => name && hasMention(body, name));
}

/**
 * People whose name or username starts with the query, then people with a later word that starts with it. Agents, then people of the
 * conversation, come first in each group. A name that matches neither way is left out, so a finished `@Ana Ruiz `
 * does not open the menu again.
 */
export function rankPeople(people: readonly CommentUser[], query: string, options: RankPeopleOptions = {}): CommentUser[] {
  const q = foldName(query);
  const participants = new Set(options.participants);
  const seen = new Set<string>();
  const groups: CommentUser[][] = [[], [], [], [], [], []];
  for (const person of people) {
    if (person.id === options.exclude || seen.has(person.id)) continue;
    seen.add(person.id);
    const tier = person.username && foldName(person.username).startsWith(q) ? 0 : rankMentionName(displayName(person), q);
    if (tier === 0 || tier === 1) groups[tier * 3 + (person.kind === "agent" ? 0 : participants.has(person.id) ? 1 : 2)]!.push(person);
  }
  return groups.flat().slice(0, options.limit ?? 6);
}

/** A person whose `@name` a message may hold. */
export interface MentionName {
  id: string;
  name: string;
}

interface MentionMatcher {
  byLowerName: Map<string, MentionName>;
  pattern: RegExp;
}

interface CachedMentionMatcher {
  length: number;
  matcher: MentionMatcher | undefined;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function mentionPattern(known: readonly MentionName[]) {
  return new RegExp(`@(${known.map((person) => escape(person.name)).join("|")})(?![\\p{L}\\p{N}\\p{M}_-]|\\.[\\p{L}\\p{N}_])`, "iuy");
}

function createMentionMatcher(known: readonly MentionName[]): MentionMatcher | undefined {
  if (known.length === 0) return undefined;
  const byLowerName = new Map<string, MentionName>();
  for (const person of known) {
    const key = person.name.toLowerCase();
    if (!byLowerName.has(key)) byLowerName.set(key, person);
  }
  return { byLowerName, pattern: mentionPattern(known) };
}

const pluginPeople = new WeakMap<object, readonly MentionName[]>();
const mentionMatchers = new WeakMap<readonly MentionName[], CachedMentionMatcher>();

function matcherFor(people: readonly MentionName[]): MentionMatcher | undefined {
  const cached = mentionMatchers.get(people);
  if (cached && cached.length === people.length) return cached.matcher;
  const known = [...people].filter((person) => person.name).sort((a, b) => b.name.length - a.name.length);
  const matcher = createMentionMatcher(known);
  mentionMatchers.set(people, { length: people.length, matcher });
  return matcher;
}

/**
 * Splits text at the `@Name` of each person, with the rule of `mentionPlugin()`: the `@` follows a space, an opening
 * mark, or the start, the name ends before a letter or a digit, and longer names win.
 */
export function splitMentions(text: string, people: readonly MentionName[]): Array<string | MentionName> {
  if (people.length === 0 || !text.includes("@")) return [text];
  const matcher = matcherFor(people);
  if (!matcher) return [text];
  const { byLowerName, pattern } = matcher;
  const parts: Array<string | MentionName> = [];
  let start = 0;
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at > 0 && !mentionLead.test(text[at - 1]!)) continue;
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    const person = match && byLowerName.get(match[1]!.toLowerCase());
    if (!match || !person) continue;
    if (at > start) parts.push(text.slice(start, at));
    parts.push(person);
    start = at + match[0].length;
    at = start - 1;
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

/** The people whose `@name` a plugin of `mentionPlugin()` marks, longest name first. A renderer without Markdown-it reads them. */
export function mentionNamesOf(plugin: object): readonly MentionName[] | undefined {
  return pluginPeople.get(plugin);
}

/**
 * A Markdown plugin that turns `@Name` of each given person into a `comment-mention` element. It reads text only, so
 * code spans, code blocks, and link targets keep their `@`. Longer names win, so `@Ana Ruiz` is not cut to `@Ana`, and
 * case does not matter, as in the composer.
 */
export function mentionPlugin(people: readonly MentionName[]): ComarkPlugin {
  const known = [...new Map(people.filter((person) => person.name).map((person) => [person.name, person])).values()]
    .sort((a, b) => b.name.length - a.name.length);
  const matcher = createMentionMatcher(known);
  mentionMatchers.set(known, { length: known.length, matcher });
  const plugin: ComarkPlugin = {
    name: "vitehub-comment-mentions",
    markdownItPlugins: [(md: MarkdownIt) => {
      md.inline.ruler.before("text", "vitehub_comment_mention", (state, silent) => {
        if (!matcher || state.src[state.pos] !== "@") return false;
        const lead = state.src[state.pos - 1];
        if (lead !== undefined && !mentionLead.test(lead)) return false;
        matcher.pattern.lastIndex = state.pos;
        const match = matcher.pattern.exec(state.src);
        if (!match) return false;
        const person = matcher.byLowerName.get(match[1]!.toLowerCase());
        if (!person) return false;
        if (!silent) {
          const token = state.push("mdc_inline_component", mentionTag, 0);
          token.attrs = [["user", person.id], ["label", person.name]];
        }
        state.pos += match[0].length;
        return true;
      });
    }],
  };
  pluginPeople.set(plugin, known);
  return plugin;
}
