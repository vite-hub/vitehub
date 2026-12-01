import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "@vue/server-renderer";
import { describe, expect, it } from "vitest";
import { Chat } from "../src/components/chat.ts";
import { Markdown } from "../src/components/markdown.ts";
import html from "@comark/vue/plugins/html";
import type { ComarkPlugin } from "@comark/vue";
import { createViteHubUI } from "../src/config.ts";

describe("UI server rendering", () => {
  it("renders retained Markdown images as accessible previews and permits custom images", async () => {
    const value = "![chart.png](/files/retained-image)";
    const app = createSSRApp({ render: () => h(Markdown, { value }) });
    app.use(createViteHubUI());
    const html = await renderToString(app);
    expect(html).toContain('aria-label="Preview chart.png"');
    expect(html).toContain('src="/files/retained-image"');
    expect(html).toContain('alt="chart.png"');
    expect(html).not.toContain('role="dialog"');

    const custom = createSSRApp({ render: () => h(Markdown, {
      components: { img: defineComponent({ setup: () => () => h("span", "Custom image") }) },
      value,
    }) });
    expect(await renderToString(custom)).toContain("Custom image");
  });

  it("renders a code fence with the code-block parts", async () => {
    const value = "```ts [server/app.ts] {2}\nconst a = 1;\nconst b = 2;\n```";
    const html = await renderToString(createSSRApp({ render: () => h(Markdown, { value }) }));
    expect(html).toContain('data-slot="markdown"');
    expect(html).toContain('data-slot="code-block"');
    expect(html).toContain("server/app.ts");
    expect(html.match(/data-slot="code-block-line"/g)).toHaveLength(2);
    expect(html).toContain('data-kind="highlighted"');
    expect(html).not.toContain("ck-bar");
  });

  it("composes custom Markdown plugins with built-in math support", async () => {
    let customPluginRuns = 0;
    const app = createSSRApp({
      render: () => h(Markdown, {
        plugins: [{
          name: "custom",
          markdownItPlugins: [() => { customPluginRuns++; }],
        }],
        value: "Inline $x$",
      }),
    });

    const html = await renderToString(app);
    expect(customPluginRuns).toBe(1);
    expect(html).toContain("vh-math-fallback");
  });

  it.each(["task-list", "components", "attributes", "alert", "frontmatter"])("replaces the %s Markdown default with the caller's plugin", async (name) => {
    const plugin: ComarkPlugin = {
      name,
      pre(state) {
        state.markdown = state.markdown.replace("Original", "Overridden");
      },
    };
    const app = createSSRApp({
      render: () => h(Markdown, {
        plugins: [plugin],
        value: "Original\n\nInline $x$",
      }),
    });

    const output = await renderToString(app);
    expect(output).toContain("Overridden");
    expect(output).not.toContain("Original");
    expect(output).toContain("vh-math-fallback");
  });

  it("does not render raw HTML from Agent messages", async () => {
    const app = createSSRApp({
      render: () => h(Markdown, {
        value: '<script>globalThis.__vitehubXss = true</script>\n\n<div onmouseover="globalThis.__vitehubXss = true">message</div>',
      }),
    });

    const html = await renderToString(app);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('onmouseover="');
    expect(html).toContain("message");
  });

  it("rejects the HTML plugin through public Markdown", async () => {
    const app = createSSRApp({
      render: () => h(Markdown, {
        plugins: [html()],
        value: '<script>globalThis.__vitehubXss = true</script>message',
      }),
    });

    await expect(renderToString(app)).rejects.toMatchObject({ code: "UI_R0002" });
  });

  it("preserves non-HTML Markdown defaults", async () => {
    const app = createSSRApp({
      render: () => h(Markdown, { value: "- [x] completed" }),
    });

    const html = await renderToString(app);
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("completed");
  });

  it("links bare URLs", async () => {
    const app = createSSRApp({
      render: () => h(Markdown, { value: "See https://vitehub.dev/docs for details." }),
    });

    const html = await renderToString(app);
    expect(html).toMatch(/<a [^>]*href="https:\/\/vitehub\.dev\/docs"/);
  });

  it("renders Nuxt UI components without registering them on the app", async () => {
    const app = createSSRApp({
      render: () =>
        h(Chat, {
          messages: [
            { id: "user-1", parts: [{ text: "Inspect the failing check", type: "text" }], role: "user" },
          ],
        }),
    });

    app.use(createViteHubUI());
    // The parts import Nuxt UI themselves, so the app's component namespace stays its own.
    for (const name of ["UButton", "UIcon"]) expect(app.component(name), name).toBeUndefined();

    const html = await renderToString(app);
    expect(html).toContain("Inspect the failing check");
    expect(html).toContain('data-role="user"');
  });

  it("renders AI SDK messages without browser globals", async () => {
    const app = createSSRApp({
      render: () =>
        h(Chat, {
          messages: [
            { id: "user-1", parts: [{ text: "Hello", type: "text" }], role: "user" },
            {
              id: "assistant-1",
              parts: [{ text: "**Hello** back", type: "text" }],
              role: "assistant",
            },
          ],
        }),
    });
    const html = await renderToString(app);
    expect(html).toContain('data-message-id="assistant-1"');
    expect(html).toMatch(/data-slot="chat-message"[^>]*data-role="user"[^>]*><div data-slot="message" data-align="end"/);
    expect(html).toContain("<strong>Hello</strong>");
  });
});
