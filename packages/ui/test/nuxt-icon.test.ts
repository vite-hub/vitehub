import { renderToString } from "@vue/server-renderer";
import { describe, expect, it } from "vitest";
import { createSSRApp, defineComponent, h } from "vue";
import { createViteHubUI } from "../src/config.ts";
import { nuxtIconComponent } from "../src/internal/nuxt-icon.ts";
import { Button } from "../registry/button/index.ts";
import { ViteHubIcon } from "../src/ui-sdk/stand-ins.ts";

const named = (tag: string) => defineComponent({ props: { name: String }, setup: (props) => () => h("i", { "data-from": tag, "data-name": props.name }) });

async function renderIcon(before?: (app: ReturnType<typeof createSSRApp>) => void, after?: (app: ReturnType<typeof createSSRApp>) => void, name = "i-mingcute-add-line"): Promise<string> {
  const app = createSSRApp({ render: () => h(ViteHubIcon, { name }) });
  before?.(app);
  app.use(createViteHubUI({ iconComponent: nuxtIconComponent(app) }));
  after?.(app);
  return renderToString(app);
}

describe("icons in the Nuxt plugin", () => {
  it("is the Icon of @nuxt/icon, which draws app icon names, when the app has it", async () => {
    const html = await renderIcon((app) => app.component("Icon", named("nuxt-icon")), undefined, "i-lucide-plus");
    expect(html).toContain('data-from="nuxt-icon"');
    expect(html).toContain('data-name="i-lucide-plus"');
  });

  it.each(["i-mingcute-add-line", "i-mingcute-arrow-up-line"])("draws %s without asking bare Nuxt Icon for MingCute", async (name) => {
    const html = await renderIcon((app) => app.component("Icon", named("nuxt-icon")), undefined, name);
    expect(html).toContain('<svg fill="currentColor"');
    expect(html).toContain("<path d=");
    expect(html).not.toContain("data-from");
  });

  it("uses Nuxt Icon after plugin registration even when the host has its own UIcon", async () => {
    const html = await renderIcon((app) => app.component("UIcon", named("host")), (app) => app.component("Icon", named("nuxt-icon")), "i-lucide-check");
    expect(html).toContain('data-from="nuxt-icon"');
    expect(html).not.toContain('data-from="host"');
  });

  it("is the drawn Lucide icon when the app has no @nuxt/icon", async () => {
    const html = await renderIcon(undefined, undefined, "i-lucide-check");
    expect(html).toContain("<svg");
    expect(html).not.toContain("data-from");
  });
});

describe("button links", () => {
  const linkComponent = defineComponent({
    props: { external: Boolean, to: String },
    setup: (props, { slots }) => () => h("a", { href: props.external ? props.to : `/portal${props.to}` }, slots.default?.()),
  });

  it("uses the app router for internal links and lets it handle external links", async () => {
    const app = createSSRApp({ render: () => h("div", [
      h(Button, { label: "Guide", to: "/guide" }, { icon: () => h(ViteHubIcon, { name: "i-lucide-check" }) }),
      h(Button, { external: true, label: "Site", to: "https://example.com" }),
    ]) });
    app.use(createViteHubUI({ linkComponent }));
    const html = await renderToString(app);
    expect(html).toContain('href="/portal/guide"');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('aria-hidden="true"');
  });

  it.each(["disabled", "loading"])("prevents navigation when %s", async (state) => {
    const app = createSSRApp({ render: () => h(Button, { [state]: true, label: "Guide", to: "/guide" }) });
    app.use(createViteHubUI({ linkComponent }));
    const html = await renderToString(app);
    expect(html).toContain("<button");
    expect(html).toContain("disabled");
    expect(html).not.toContain("href=");
  });
});
