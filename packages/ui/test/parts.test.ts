// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mount } from "@vue/test-utils";
import { renderToString } from "@vue/server-renderer";
import { createSSRApp, h, nextTick, ref, type VNode } from "vue";
import { describe, expect, it } from "vitest";
import {
  Attachment,
  AttachmentAction,
  AttachmentContent,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
  Bubble,
  BubbleContent,
  BubbleReactions,
  Marker,
  MarkerContent,
  MarkerIcon,
  MarkerSeparator,
  Message,
  MessageContent,
  MessageFooter,
  SidebarFooter,
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "../src/index.ts";

function unlayeredRules(stylesheet: string): { body: string; prelude: string }[] {
  const rules: { body: string; prelude: string }[] = [];
  let depth = 0;
  let prelude = "";
  let start = 0;
  for (let index = 0; index < stylesheet.length; index++) {
    const char = stylesheet[index];
    if (char === "{") {
      if (depth === 0) start = index;
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0) {
        const rule = { body: stylesheet.slice(start + 1, index), prelude: prelude.trim() };
        if (/^@media\b/.test(rule.prelude)) rules.push(...unlayeredRules(rule.body));
        else if (!rule.prelude.startsWith("@layer")) rules.push(rule);
        prelude = "";
      }
    } else if (depth === 0) prelude = char === ";" ? "" : prelude + char;
  }
  return rules;
}

describe("shadcn/ui parts", () => {
  it.each([false, true])("keeps sidebar actions below the rows and the trailing control last with stacked=%s", (stacked) => {
    const footer = mount(() => h(SidebarFooter, { stacked }, {
      default: () => h("button", "Working"),
      actions: () => h("a", { href: "/" }, "Visit site"),
      trailing: () => h("button", "Add"),
    }));
    const actions = footer.get('[data-slot="sidebar-footer-actions"]');
    expect(actions.attributes("data-stacked")).toBe(stacked ? "" : undefined);
    expect(footer.findAll("button, a").map(item => item.text())).toEqual(["Working", "Visit site", "Add"]);
    expect(actions.get('[data-slot="sidebar-footer-trailing"]').text()).toBe("Add");
  });

  it("leaves out the action row when the sidebar only has footer content", () => {
    const footer = mount(SidebarFooter, { slots: { default: "Settings" } });
    expect(footer.text()).toBe("Settings");
    expect(footer.find('[data-slot="sidebar-footer-actions"]').exists()).toBe(false);
  });

  it("renders a conversation turn with the shadcn/ui slots and variants", () => {
    const wrapper = mount(() =>
      h(Message, { align: "end", class: "max-w-sm" }, () =>
        h(MessageContent, () => [
          h(Bubble, { variant: "soft" }, () => [
            h(BubbleContent, null, {
              default: () => "Read the docs",
              render: ({ props, children }: { props: Record<string, unknown>; children: () => VNode[] }) => h("a", { ...props, href: "/docs" }, children()),
            }),
            h(BubbleReactions, { side: "top" }, () => "👍"),
          ]),
          h(MessageFooter, () => "Sent"),
        ]),
      ),
    );

    const message = wrapper.get("[data-slot=message]");
    expect(message.attributes()).toMatchObject({ class: "max-w-sm", "data-align": "end" });
    expect(wrapper.get("[data-slot=bubble]").attributes()).toMatchObject({ "data-align": "start", "data-variant": "soft" });
    const content = wrapper.get("[data-slot=bubble-content]");
    expect(content.element.tagName).toBe("A");
    expect(content.attributes("href")).toBe("/docs");
    expect(wrapper.get("[data-slot=bubble-reactions]").attributes()).toMatchObject({ "data-align": "end", "data-side": "top" });
    expect(wrapper.get("[data-slot=message-footer]").text()).toBe("Sent");
  });

  it("renders markers as separators or links and hides their icons", () => {
    const wrapper = mount(() => [
      h(MarkerSeparator, () => h(MarkerContent, () => "Today")),
      h(Marker, { variant: "outline" }, () => h(MarkerContent, () => "Explored 4 files")),
      h(Marker, { href: "#latest" }, {
        render: ({ props, children }: { props: Record<string, unknown>; children: VNode }) => h("a", props, [children]),
        default: () => [h(MarkerIcon, () => "•"), h(MarkerContent, () => "Jump to latest")],
      }),
    ]);

    expect(wrapper.get("[data-slot=marker-separator]").text()).toBe("Today");
    const [outline, link] = wrapper.findAll("[data-slot=marker]");
    expect(outline!.attributes("data-variant")).toBe("outline");
    expect(link!.element.tagName).toBe("A");
    expect(link!.attributes()).toMatchObject({ "data-variant": "ghost", href: "#latest" });
    expect(link!.text()).toBe("•Jump to latest");
    expect(wrapper.get("[data-slot=marker-icon]").attributes("aria-hidden")).toBe("true");
  });

  it("renders trace lines with status, icon, title, and description", () => {
    const wrapper = mount(() =>
      h(Trace, () => [
        h(TraceLine, { status: "running" }, () => [
          h(TraceIcon, () => "⟳"),
          h(TraceTitle, () => "Running pnpm build"),
          h(TraceDescription, () => "4 s"),
        ]),
        h(TraceLine, () => h(TraceTitle, () => "Ran pnpm install")),
      ]),
    );

    const [running, done] = wrapper.findAll("[data-slot=trace-line]");
    expect(running!.element.tagName).toBe("SPAN");
    expect(running!.attributes("data-status")).toBe("running");
    expect(done!.attributes("data-status")).toBeUndefined();
    expect(wrapper.get("[data-slot=trace-icon]").attributes("aria-hidden")).toBe("true");
    expect(wrapper.get("[data-slot=trace-description]").text()).toBe("4 s");
  });

  it("expands a trace line with a native button and supports v-model:open", async () => {
    const open = ref(false);
    const wrapper = mount(
      () =>
        h(Trace, () =>
          h(
            TraceCollapsible,
            { open: open.value, "onUpdate:open": (value: boolean) => (open.value = value) },
            () => [
              h(TraceCollapsibleTrigger, () => h(TraceLine, () => h(TraceTitle, () => "Ran node --version"))),
              h(TraceCollapsibleContent, { class: "font-mono" }, () => "v24.18.0"),
            ],
          ),
        ),
      { attachTo: document.body },
    );

    const trigger = wrapper.get("[data-slot=trace-collapsible-trigger]");
    expect(trigger.element.tagName).toBe("BUTTON");
    expect(trigger.attributes()).toMatchObject({ "aria-expanded": "false", type: "button" });
    expect(wrapper.find("[data-slot=trace-collapsible-content-inner]").exists()).toBe(false);

    await trigger.trigger("click");
    await nextTick();
    expect(open.value).toBe(true);
    expect(trigger.attributes("aria-expanded")).toBe("true");
    const inner = wrapper.get("[data-slot=trace-collapsible-content-inner]");
    expect(inner.attributes("class")).toBe("font-mono");
    expect(inner.text()).toBe("v24.18.0");
    expect(trigger.attributes("aria-controls")).toBe(wrapper.get("[data-slot=trace-collapsible-content]").attributes("id"));
    wrapper.unmount();
  });

  it("renders an attachment with its state and a full-size native trigger", () => {
    const wrapper = mount(
      () =>
        h(Attachment, { orientation: "vertical", size: "sm", status: "uploading" }, () => [
          h(AttachmentTrigger, { "aria-label": "Open report.pdf" }),
          h(AttachmentMedia, { kind: "image" }, () => h("img", { alt: "", src: "/report.png" })),
          h(AttachmentContent, () => h(AttachmentTitle, () => "report.pdf")),
          h(AttachmentAction, { label: "Remove report.pdf" }),
        ]),
    );

    expect(wrapper.get("[data-slot=attachment]").attributes()).toMatchObject({
      "data-orientation": "vertical",
      "data-size": "sm",
      "data-status": "uploading",
    });
    expect(wrapper.get("[data-slot=attachment-trigger]").attributes()).toMatchObject({ "aria-label": "Open report.pdf", type: "button" });
    expect(wrapper.get("[data-slot=attachment-media]").attributes("data-kind")).toBe("image");
    const action = wrapper.get("[data-slot=attachment-action]");
    expect(action.element.tagName).toBe("BUTTON");
    expect(action.attributes()).toMatchObject({ "aria-label": "Remove report.pdf", type: "button" });
  });

  it("renders on the server", async () => {
    const html = await renderToString(
      createSSRApp(() =>
        h(Trace, () =>
          h(TraceCollapsible, { defaultOpen: true }, () => [
            h(TraceCollapsibleTrigger, () => h(TraceLine, { status: "error" }, () => h(TraceTitle, () => "Failed to run pnpm lint"))),
            h(TraceCollapsibleContent, () => "2 errors"),
          ]),
        ),
      ),
    );
    expect(html).toContain('data-slot="trace-line" data-status="error"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("2 errors");
  });

  it("styles parts in the components layer so utility classes win", () => {
    const stylesheet = readFileSync(resolve(import.meta.dirname, "../styles.css"), "utf8");
    expect(stylesheet.trimStart().split("\n")[1]).toBe("@layer theme, base, comark, components, utilities;");
    const parts = stylesheet.slice(stylesheet.indexOf("@layer components {"));
    expect(parts).toContain("@layer components {");
    for (const [item, slot] of [["marker", "marker"], ["message", "message"], ["bubble", "bubble-content"], ["attachment", "attachment"], ["prompt-input", "prompt-input-submit"], ["chat", "chat"], ["chat-message", "chat-message"], ["message-parts", "message-parts"], ["chat-session", "chat-session"], ["tool-list", "tool-list"], ["trace", "trace-line"], ["trace", "trace-collapsible-content-inner"], ["trace-run", "trace-run"], ["agent-session", "agent-session"]]) {
      const css = readFileSync(resolve(import.meta.dirname, `../registry/${item}/${item}.css`), "utf8");
      expect(css.slice(css.indexOf("@layer components {")), item).toContain(`[data-slot="${slot}"]`);
    }
  });

  it("checks every unlayered selector inside media queries", () => {
    const rules = unlayeredRules(`
      @media (hover: hover) {
        .vh-chat__scroll-button:hover { color: white; }
        .vh-chat { height: 100%; }
        @media (pointer: fine) { .vh-file-tree { width: 100%; } }
        @layer components { .vh-session { height: 100%; } }
      }
    `);
    expect(rules.map(({ prelude }) => prelude)).toEqual([
      ".vh-chat__scroll-button:hover",
      ".vh-chat",
      ".vh-file-tree",
    ]);
  });

  it("keeps component rules in a layer, so a utility class such as h-96 on Chat wins", () => {
    const raw = readFileSync(resolve(import.meta.dirname, "../styles.css"), "utf8").replace(
      /^@import "\.\/(styles\/[\w-]+\.css)";$/gm,
      (_, file: string) => readFileSync(resolve(import.meta.dirname, `../${file}`), "utf8"),
    );
    const stylesheet = raw.replace(/\/\*[\s\S]*?\*\//g, "");
    const unlayered = unlayeredRules(stylesheet);
    const restylesNuxtUI = /^\.vh-ws-examples-menu \[data-slot="(group|label|item|itemWrapper|itemTrailing)"\]|^\.vh-typeset(-chat)?[ [>]|^\.vh-image-(overlay|dialog|dialog__action)\b|^(\.dark )?\.vh-primitive-|^\[data-slot="comment-composer"\] \[data-slot="attachment"\]:has\(> \[data-slot="attachment-media"\]\[data-kind="image"\]\) \[data-slot="attachment-actions"\] > button/;
    for (const { body, prelude } of unlayered) {
      if (prelude === ":root" || prelude.startsWith(":where(:root,")) continue;
      if (prelude === ':is([data-part="comment-image-stack-remove"], [data-slot="comment-image-stack-remove"])') continue;
      if (prelude.startsWith("@")) expect(body, prelude).toMatch(/vh-primitive-/);
      else expect(prelude).toMatch(restylesNuxtUI);
    }
    for (const root of ['[data-slot="chat"]', '[data-slot="chat-session"]', ".vh-typeset", '[data-slot="tool-list"]'])
      expect(unlayered.map(({ prelude }) => prelude), root).not.toContain(root);
  });
});
