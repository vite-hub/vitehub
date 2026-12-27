// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, h } from "vue";
import type { CommentMessage } from "@vite-hub/comments/client";
import { CommentReply } from "../src/components/comment-thread.ts";
import { mentionNamesOf, mentionPlugin, mentionTag, splitMentions, type MentionName } from "../src/internal/comment-mentions.ts";
import { markdownParser } from "../src/internal/markdown-string-core.ts";
import { Markdown, renderInline } from "../src/standalone/markdown.ts";
import { mountTest } from "./support/dom.ts";

afterEach(() => {
  document.body.innerHTML = "";
});

function runMentionPluginRule(people: readonly MentionName[], src: string) {
  const plugin = mentionPlugin(people);
  let rule: ((state: {
    pos: number;
    push: (type: string, tag: string, nesting: number) => { attrs?: Array<[string, string]> };
    src: string;
  }, silent: boolean) => boolean) | undefined;
  const fakeMd = {
    inline: {
      ruler: {
        before(_before: string, _name: string, fn: NonNullable<typeof rule>) {
          rule = fn;
        },
      },
    },
  };
  for (const mdPlugin of plugin.markdownItPlugins ?? []) {
    mdPlugin(fakeMd as never);
  }
  const tokens: Array<{ attrs?: Array<[string, string]>; tag: string; type: string }> = [];
  const state = {
    pos: 0,
    push(type: string, tag: string) {
      const token: { attrs?: Array<[string, string]>; tag: string; type: string } = { tag, type };
      tokens.push(token);
      return token;
    },
    src,
  };
  for (let at = src.indexOf("@"); at !== -1; at = src.indexOf("@", state.pos)) {
    state.pos = at;
    if (!rule?.(state, false)) state.pos = at + 1;
  }
  return tokens;
}

describe("splitMentions", () => {
  it("matches names case-insensitively and prefers longer overlapping prefixes regardless of order", () => {
    const people: MentionName[] = [
      { id: "ada", name: "Ada" },
      { id: "ada-lovelace", name: "Ada Lovelace" },
    ];
    expect(splitMentions("Hi @ada lovelace and @ADA, plus @Ada Lovelace and @Ada!", people)).toEqual([
      "Hi ",
      { id: "ada-lovelace", name: "Ada Lovelace" },
      " and ",
      { id: "ada", name: "Ada" },
      ", plus ",
      { id: "ada-lovelace", name: "Ada Lovelace" },
      " and ",
      { id: "ada", name: "Ada" },
      "!",
    ]);
    expect(splitMentions("Not @Adaline, not mail@Ada, not @Ada.L", people)).toEqual([
      "Not @Adaline, not mail@Ada, not @Ada.L",
    ]);
  });

  it("preserves first-in-sorted-order semantics for duplicate lowercase names", () => {
    const people: MentionName[] = [
      { id: "first", name: "Alex Chen" },
      { id: "second", name: "alex chen" },
    ];
    expect(splitMentions("Ping @ALEX CHEN and @alex chen", people)).toEqual([
      "Ping ",
      { id: "first", name: "Alex Chen" },
      " and ",
      { id: "first", name: "Alex Chen" },
    ]);
  });

  it("handles Unicode names and regex metacharacters", () => {
    const people: MentionName[] = [
      { id: "sofia", name: "Sofía Benítez" },
      { id: "jurgen", name: "Jürgen Müller" },
      { id: "cpp", name: "C++ Dev (Core)" },
    ];
    expect(splitMentions("(@SOFÍA BENÍTEZ) & @jürgen müller with @C++ Dev (Core).", people)).toEqual([
      "(",
      { id: "sofia", name: "Sofía Benítez" },
      ") & ",
      { id: "jurgen", name: "Jürgen Müller" },
      " with ",
      { id: "cpp", name: "C++ Dev (Core)" },
      ".",
    ]);
  });

  it("handles empty segments, non-@ text, empty names, and repeated calls with the same array", () => {
    const people: MentionName[] = [
      { id: "empty", name: "" },
      { id: "ada", name: "Ada" },
    ];
    expect(splitMentions("", [])).toEqual([""]);
    expect(splitMentions("", people)).toEqual([""]);
    expect(splitMentions("Plain comment without mentions", people)).toEqual(["Plain comment without mentions"]);
    expect(splitMentions("Only @unknown here", [{ id: "empty", name: "" }])).toEqual(["Only @unknown here"]);
    expect(splitMentions("@Ada", people)).toEqual([{ id: "ada", name: "Ada" }]);
    expect(splitMentions("Again @ada and @Ada", people)).toEqual([
      "Again ",
      { id: "ada", name: "Ada" },
      " and ",
      { id: "ada", name: "Ada" },
    ]);
  });

  it("recompiles when a caller appends to the people array", () => {
    const people: MentionName[] = [{ id: "ada", name: "Ada" }];
    expect(splitMentions("Hi @Ada and @Grace", people)).toEqual([
      "Hi ",
      { id: "ada", name: "Ada" },
      " and @Grace",
    ]);
    people.push({ id: "grace", name: "Grace" });
    expect(splitMentions("Hi @Ada and @Grace", people)).toEqual([
      "Hi ",
      { id: "ada", name: "Ada" },
      " and ",
      { id: "grace", name: "Grace" },
    ]);
  });
});

describe("mentionPlugin", () => {
  it("resolves case-insensitive, overlapping, Unicode, and duplicate lowercase mentions via O(1) lookup", () => {
    const people: MentionName[] = [
      { id: "ada", name: "Ada" },
      { id: "ada-lovelace", name: "Ada Lovelace" },
      { id: "first", name: "Alex Chen" },
      { id: "second", name: "alex chen" },
      { id: "sofia", name: "Sofía Benítez" },
    ];
    const tokens = runMentionPluginRule(
      people,
      "@ADA LOVELACE, @ada, @ALEX CHEN, (@sofía benítez), mail@Ada",
    );
    expect(tokens).toEqual([
      { attrs: [["user", "ada-lovelace"], ["label", "Ada Lovelace"]], tag: mentionTag, type: "mdc_inline_component" },
      { attrs: [["user", "ada"], ["label", "Ada"]], tag: mentionTag, type: "mdc_inline_component" },
      { attrs: [["user", "first"], ["label", "Alex Chen"]], tag: mentionTag, type: "mdc_inline_component" },
      { attrs: [["user", "sofia"], ["label", "Sofía Benítez"]], tag: mentionTag, type: "mdc_inline_component" },
    ]);
  });

  it("returns a stable people array from mentionNamesOf sorted longest first", () => {
    const plugin = mentionPlugin([
      { id: "ada", name: "Ada" },
      { id: "ada-lovelace", name: "Ada Lovelace" },
    ]);
    const first = mentionNamesOf(plugin);
    const second = mentionNamesOf(plugin);
    expect(first).toBe(second);
    expect(first).toEqual([
      { id: "ada-lovelace", name: "Ada Lovelace" },
      { id: "ada", name: "Ada" },
    ]);
  });
});

describe("standalone Markdown mention rendering", () => {
  const Chip = defineComponent({
    props: { label: { default: "", type: String }, user: { default: "", type: String } },
    setup: (props) => () => h("span", { "data-slot": "comment-mention", "data-user": props.user }, `@${props.label}`),
  });

  it("renders single-plugin, mixed-plugin, multi-plugin, and non-@ comments accurately", () => {
    const adaPlugin = mentionPlugin([
      { id: "ada", name: "Ada" },
      { id: "ada-lovelace", name: "Ada Lovelace" },
    ]);
    const sofiaPlugin = mentionPlugin([{ id: "sofia", name: "Sofía Benítez" }]);

    const single = mountTest(Markdown, {
      props: {
        components: { "comment-mention": Chip },
        plugins: [{ name: "unrelated-plugin" }, adaPlugin],
        value: "Hi **@ada lovelace** and *@ADA*\nPlain line without mentions\n\nSkip `@Ada` and https://example.com/@Ada",
      },
    });
    expect(single.findAll('[data-slot="comment-mention"]').map((el) => [el.text(), el.attributes("data-user")])).toEqual([
      ["@Ada Lovelace", "ada-lovelace"],
      ["@Ada", "ada"],
    ]);
    expect(single.find("code").text()).toBe("@Ada");
    expect(single.find("a").attributes("href")).toBe("https://example.com/@Ada");

    const merged = mountTest(Markdown, {
      props: {
        components: { "comment-mention": Chip },
        plugins: [adaPlugin, sofiaPlugin],
        value: "Looping in @Ada Lovelace and @sofía benítez",
      },
    });
    expect(merged.findAll('[data-slot="comment-mention"]').map((el) => [el.text(), el.attributes("data-user")])).toEqual([
      ["@Ada Lovelace", "ada-lovelace"],
      ["@Sofía Benítez", "sofia"],
    ]);

    expect(renderInline("No mentions here", [{ id: "ada", name: "Ada" }], Chip)).toEqual(["No mentions here"]);
  });
});

describe("CommentReply parser cache reuse", () => {
  it("passes plugins: undefined when there are no mentions so Markdown reuses defaultParserCache", () => {
    const seenPlugins: Array<unknown[] | undefined> = [];
    const MarkdownStub = defineComponent({
      name: "Markdown",
      props: { plugins: { type: Array }, value: { type: String } },
      setup(props) {
        return () => {
          seenPlugins.push(props.plugins);
          return h("div", { "data-slot": "comment-reply-body" }, props.value);
        };
      },
    });
    const baseMessage: CommentMessage = {
      attachments: [],
      author: { id: "ana", name: "Ana Ruiz", username: "ana" },
      body: "Plain reply without mentions",
      createdAt: 1,
      id: "m1",
      mentions: [],
      threadId: "t1",
    };

    const unmentioned = mountTest(CommentReply, {
      global: { stubs: { Markdown: MarkdownStub } },
      props: { message: baseMessage, people: [{ id: "ben", name: "Ben Soto", username: "ben" }] },
    });
    expect(seenPlugins).toEqual([undefined]);

    const preset = [{ name: "badge" }];
    const parserA = markdownParser(preset, undefined, seenPlugins[0] as never);
    const parserB = markdownParser(preset, undefined, undefined);
    expect(parserA).toBe(parserB);
    unmentioned.unmount();

    seenPlugins.length = 0;
    const mentioned = mountTest(CommentReply, {
      global: { stubs: { Markdown: MarkdownStub } },
      props: {
        message: { ...baseMessage, body: "Hi @Ben Soto", id: "m2", mentions: ["ben"] },
        people: [{ id: "ben", name: "Ben Soto", username: "ben" }],
      },
    });
    expect(seenPlugins).toHaveLength(1);
    expect(seenPlugins[0]).toHaveLength(1);
    expect(mentionNamesOf(seenPlugins[0]![0] as object)).toEqual([{ id: "ben", name: "Ben Soto" }]);
    expect(markdownParser(preset, undefined, seenPlugins[0] as never)).not.toBe(parserA);
    mentioned.unmount();
  });
});
